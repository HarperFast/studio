import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import type { EntityIds } from '@/features/auth/store/authStore';
import { checkInstanceOperationAllowed } from '@/hooks/checkOperationPermission';
import { useInstanceAuth } from '@/hooks/useAuth';
import { predatesGetAnalytics } from '@/integrations/api/instance/status/getAnalytics';
import { getConfigurationQueryOptions, readAnalyticsOff } from '@/integrations/api/instance/status/getConfiguration';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { errorStatus } from '@/lib/errorStatus';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

export type AnalyticsProblem =
	| { kind: 'too-old'; version: string }
	| { kind: 'sign-in-refused' }
	| { kind: 'role-refused' }
	| { kind: 'off'; aggregatePeriod: number | undefined }
	| { kind: 'check-failed'; error: Error }
	/** Nothing recorded lately, on an instance whose configuration can't be read, so it may be off or just quiet. */
	| { kind: 'maybe-off' };

export interface AnalyticsCapability {
	/** Whether the charts may have something to draw. With analytics off they still can, from what was recorded
	 *  before, so `problem` can be set beside it. */
	supported: boolean;
	problem?: AnalyticsProblem;
	isLoading: boolean;
	/** True while a check is in flight, including a `retry()`, during which `problem` stays set. */
	isFetching: boolean;
	retry: () => void;
}

/** Capability-probe metrics tried in priority order. The probe considers
 *  `get_analytics` supported if any metric resolves without a transport
 *  error. Querying a list rather than a single metric avoids a false
 *  negative on Harper builds where the chosen metric was renamed or
 *  disabled. `resource-usage` comes first because Harper writes it every
 *  time it aggregates, however quiet the instance (harper v5.4.6
 *  `resources/analytics/write.ts:1339`, the same in 4.6), so no rows of it
 *  means nothing was recorded. */
const PROBE_METRICS: readonly string[] = [
	'resource-usage',
	'utilization',
	'cpu-usage',
	'memory',
];

export const PROBE_WINDOW_MINUTES = 5;
const PROBE_STALE_TIME_MS = 30 * 60_000;
const NOTHING_RECORDED_POLL_MS = 60_000;

/** 401/403 mean the *credentials* are bad, not that a metric is missing —
 *  every other metric would fail identically, and React Query retries
 *  can't fix expired auth. */
function isAuthStatusError(err: unknown): boolean {
	const status = errorStatus(err);
	return status === 401 || status === 403;
}

/** True when the error is plausibly a "this metric isn't emitted on this
 *  build" signal (HTTP 4xx, excluding 401/403 auth failures). False when
 *  the error is transport-level (5xx, timeout, network) — those mean the
 *  *instance* is unhealthy, so walking to the next metric just compounds
 *  load on an already struggling Harper. */
function isMetricNotFoundError(err: unknown): boolean {
	const status = errorStatus(err);
	if (typeof status !== 'number') { return false; }
	return status >= 400 && status < 500 && !isAuthStatusError(err);
}

function describeProbeError(error: Error): AnalyticsProblem {
	const status = errorStatus(error);
	if (status === 401) { return { kind: 'sign-in-refused' }; }
	return status === 403 ? { kind: 'role-refused' } : { kind: 'check-failed', error };
}

/** A Harper too old for `get_analytics` is known from its version, so it is
 *  never asked. Analytics turned off is known from the configuration, for a
 *  user who may read that: Harper answers `get_analytics` with an empty list
 *  then, the same as an instance that hasn't recorded anything yet.
 *
 *  Otherwise it probes `get_analytics` once per instance and caches the
 *  result for 30 minutes. The probe falls through the metric list ONLY on
 *  per-metric 4xx errors (Harper version drift) — 401/403 bail immediately
 *  since bad credentials fail every metric identically; other
 *  transport-level errors also bail so a slow / unhealthy Harper isn't hit
 *  4× per attempt. Retries up to twice with exponential backoff for
 *  transient blips (never for auth errors). */
export function useAnalyticsCapability(
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig,
): AnalyticsCapability {
	const registration = useQuery(getRegistrationInfoQueryOptions(instanceParams));
	const version = registration.data?.version;
	const tooOld = predatesGetAnalytics(version);
	// One failed read is enough to go on without a version: waiting out its retries would only delay the probe.
	const awaitingVersion = registration.isPending && registration.failureCount === 0;
	const canAsk = !awaitingVersion && !tooOld;

	const permission = useInstanceAuth(instanceParams.entityId).user?.role?.permission;
	const canReadConfig = checkInstanceOperationAllowed(permission, 'get_configuration', version ?? null);
	const configuration = useQuery({
		...getConfigurationQueryOptions(instanceParams),
		enabled: canAsk && canReadConfig === true,
		select: readAnalyticsOff,
		retry: false,
		meta: { quietErrors: true },
	});
	// Not `isError`, which turns false while a failed read is tried again.
	const configUnreadable = canReadConfig === false || (!configuration.isSuccess && configuration.errorUpdateCount > 0);

	const probe = useQuery({
		queryKey: ['analytics-capability', instanceParams.entityId] as const,
		queryFn: async () => {
			const endTime = Date.now();
			const startTime = endTime - PROBE_WINDOW_MINUTES * 60_000;
			let lastError: unknown = null;
			for (const metric of PROBE_METRICS) {
				try {
					const { data } = await instanceParams.instanceClient.post<unknown>('/', {
						operation: 'get_analytics',
						metric,
						start_time: startTime,
						end_time: endTime,
					});
					return { nothingRecorded: Array.isArray(data) && data.length === 0 };
				} catch (err) {
					lastError = err;
					// Only walk the list on 4xx (metric-not-found-style).
					// 5xx / network / timeout = instance-level problem;
					// re-throw so React Query's outer retry policy decides.
					if (!isMetricNotFoundError(err)) { throw err; }
				}
			}
			throw lastError instanceof Error ? lastError : new Error('Analytics probe failed for all metrics');
		},
		enabled: canAsk,
		// Backoff can't fix expired credentials — surface auth errors at once.
		retry: (failureCount, error) => !isAuthStatusError(error) && failureCount < 2,
		retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
		// An instance that had recorded nothing may start to at any moment, so that answer isn't kept.
		staleTime: (query) => query.state.data?.nothingRecorded ? 0 : PROBE_STALE_TIME_MS,
		// Rows can only change the notice where the configuration hasn't already settled it.
		refetchInterval: (query) =>
			pollUnlessForbidden(configUnreadable && query.state.data?.nothingRecorded && NOTHING_RECORDED_POLL_MS)(query),
		gcTime: PROBE_STALE_TIME_MS,
		// The chart tabs show every failure in place. A role's refusal is an answer, so it isn't reported either.
		meta: { reportsOwnFailure: true, refusalIsAnAnswer: true },
	});

	const [lastFailure, setLastFailure] = useState<{ entityId: EntityIds; error: Error }>();
	if (probe.error && probe.error !== lastFailure?.error) {
		setLastFailure({ entityId: instanceParams.entityId, error: probe.error });
	} else if (probe.isSuccess && lastFailure) {
		setLastFailure(undefined);
	}
	// React Query drops the error of a query with no data as soon as it tries again, which would take the notice and
	// its Retry button away until that attempt settles.
	const heldError = probe.isPending && lastFailure?.entityId === instanceParams.entityId ? lastFailure.error : null;
	const probeError = probe.error ?? heldError;
	const failure = probeError ? describeProbeError(probeError) : undefined;
	const refused = !!failure && failure.kind !== 'check-failed';
	const off = configuration.isSuccess ? configuration.data : undefined;

	const describeProblem = (): AnalyticsProblem | undefined => {
		if (tooOld && version) { return { kind: 'too-old', version }; }
		if (refused) { return failure; }
		if (off) { return { kind: 'off', ...off }; }
		if (failure) { return failure; }
		return probe.data?.nothingRecorded && configUnreadable ? { kind: 'maybe-off' } : undefined;
	};

	// A failed probe doesn't stop the charts when analytics is off: they ask for other metrics over a longer range, and
	// the older recordings are all there is to see.
	const canDraw = probe.data !== undefined || (!!failure && !!off);

	return {
		supported: canDraw && !tooOld && !refused,
		problem: describeProblem(),
		isLoading: probe.isPending && !tooOld && !failure,
		isFetching: probe.isFetching || configuration.isFetching,
		retry: () => {
			if (!registration.data) { void registration.refetch(); }
			void probe.refetch();
			if (canReadConfig) { void configuration.refetch(); }
		},
	};
}
