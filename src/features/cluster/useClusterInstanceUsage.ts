import { isRunning } from '@/components/ui/utils/badgeStatus';
import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { Instance } from '@/integrations/api/api.patch';
import {
	getClusterInstanceUsageQueryOptions,
	NodeReadings,
	supportsClusterInstanceUsage,
	USAGE_WINDOW_MS,
	UsageMetric,
} from '@/integrations/api/instance/status/getClusterInstanceUsage';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo } from 'react';

const BYTES_PER_MIB = 1024 * 1024;

/** Central manager's operation proxy forwards only through these, and answers 400 when the cluster has none. */
const PROXY_ROUTES_THROUGH: ReadonlySet<string | undefined> = new Set(['RUNNING', 'PENDING_UPGRADE', 'DRAINING']);

export type MetricUsage =
	| {
		kind: 'measured';
		/** Cores for CPU, bytes for memory. */
		used: number;
		/** Of the plan's allotment. CPU can pass 100 while the instance bursts. */
		percent?: number;
	}
	| { kind: 'loading' }
	| { kind: 'unavailable'; reason: string };

export interface InstanceUsage {
	cpu: MetricUsage;
	memory: MetricUsage;
}

export const USAGE_WINDOW_MINUTES = USAGE_WINDOW_MS / 60_000;

function mayAnswer(instance: Instance) {
	if (instance.status === 'REMOVED') {
		return false;
	}
	return !(instance.status === 'TERMINATED' && instance.terminationConfirmedAt);
}

/** `reportedVersion` is null while an upgrade replaces Harper; an absent one is unknown. Both fail closed. */
function runningVersionSupported(instance: Instance): boolean {
	return supportsClusterInstanceUsage(instance.version)
		&& supportsClusterInstanceUsage(instance.reportedVersion ?? undefined);
}

/** Why `runningVersionSupported` fails for some member, the cause a user can act on first. */
function unsupportedVersionReason(answering: readonly Instance[]): string {
	const tooOld = answering.some((instance) =>
		!supportsClusterInstanceUsage(instance.version)
		|| (instance.reportedVersion != null && !supportsClusterInstanceUsage(instance.reportedVersion))
	);
	if (tooOld) {
		return 'Needs Harper 5.1.20 or later on every instance';
	}
	if (answering.some((instance) => instance.reportedVersion === null)) {
		return 'Usage returns when the version update finishes';
	}
	return 'Usage shows once every instance reports its Harper version, after its next start or restart';
}

function useMetricReadings(params: InstanceClientIdConfig, metric: UsageMetric, enabled: boolean) {
	const { data, dataUpdatedAt, isError, isPending, isFetching } = useQuery(
		getClusterInstanceUsageQueryOptions(params, metric, enabled),
	);
	// Readings cached from before the query paused (every instance stopped, or offline) wait for the next answer.
	const readings = data && Date.now() - dataUpdatedAt < USAGE_WINDOW_MS ? data : undefined;
	const loading = !readings && (isPending || isFetching || data !== undefined);
	return useMemo(() => ({ readings, isError, loading }), [readings, isError, loading]);
}

function metricUsage(
	{ readings, isError, loading }: { readings: NodeReadings | undefined; isError: boolean; loading: boolean },
	node: string | undefined,
	allotment: number | undefined,
): MetricUsage {
	// React Query keeps the last good answer through a failure; past the retry it would go stale unseen.
	if (isError) {
		return { kind: 'unavailable', reason: 'Couldn’t load usage' };
	}
	const used = node ? readings?.[node] : undefined;
	if (used !== undefined) {
		return { kind: 'measured', used, percent: allotment ? (used / allotment) * 100 : undefined };
	}
	if (loading) {
		return { kind: 'loading' };
	}
	return { kind: 'unavailable', reason: `No samples in the last ${USAGE_WINDOW_MINUTES} minutes` };
}

/** `members` is every instance in the cluster's roster, not just the rows on screen: the reads fan out to all of them. */
export function useClusterInstanceUsage(
	{ clusterId, members, isSelfManaged }: {
		clusterId: string;
		members: readonly Instance[];
		isSelfManaged: boolean;
	},
) {
	const { update: canManage } = useOrganizationClusterPermissions();
	const enabled = !isSelfManaged && canManage;
	const { answering, everyNodeSupported, anyMeasurable, anyRoutable } = useMemo(() => {
		if (!enabled) {
			return { answering: [], everyNodeSupported: false, anyMeasurable: false, anyRoutable: false };
		}
		const answering = members.filter(mayAnswer);
		return {
			answering,
			// Stopped members count too: one can start inside a poll interval and would then scan its history.
			everyNodeSupported: answering.length > 0 && answering.every(runningVersionSupported),
			anyMeasurable: answering.some((instance) => isRunning(instance.status) && !instance.useSharedProcess),
			anyRoutable: members.some((instance) => PROXY_ROUTES_THROUGH.has(instance.status)),
		};
	}, [members, enabled]);
	const instanceParams = useInstanceClientIdParams({ clusterId, forceFabricConnect: true });
	const read = enabled && everyNodeSupported && anyMeasurable && anyRoutable;
	const queryClient = useQueryClient();
	// Runs when the gate closes as well as on unmount: disabling a query doesn’t cancel a read already in flight, which
	// could still reach a member the gate now excludes.
	useEffect(() => () => {
		void queryClient.cancelQueries({ queryKey: ['cluster_instance_usage', instanceParams.entityId] });
	}, [read, queryClient, instanceParams.entityId]);
	const cpu = useMetricReadings(instanceParams, 'cpu', read);
	const memory = useMetricReadings(instanceParams, 'memory', read);

	const usageFor = useCallback((instance: Instance): InstanceUsage => {
		const unavailable = (reason: string): InstanceUsage => {
			const usage = { kind: 'unavailable', reason } as const;
			return { cpu: usage, memory: usage };
		};
		if (!everyNodeSupported) {
			return unavailable(unsupportedVersionReason(answering));
		}
		if (instance.useSharedProcess) {
			return unavailable('Runs in a shared process, so its usage can’t be told apart');
		}
		// Ahead of the readings, which React Query keeps after the instance stops.
		if (!isRunning(instance.status)) {
			return unavailable('Not running');
		}
		const node = instance.replicationFqdn;
		return {
			cpu: metricUsage(cpu, node, instance.cpuCores),
			memory: metricUsage(memory, node, instance.memoryMb && instance.memoryMb * BYTES_PER_MIB),
		};
	}, [cpu, memory, everyNodeSupported, answering]);

	return useMemo(() => ({ visible: enabled, usageFor }), [enabled, usageFor]);
}
