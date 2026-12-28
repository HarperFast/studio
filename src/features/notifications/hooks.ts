import { useNotificationAcks } from '@/features/notifications/acks';
import {
	fromOrganizationNotice,
	fromSystemStatus,
	isUpgradeNotice,
	type Notice,
} from '@/features/notifications/notices';
import { isActive } from '@/features/notifications/notificationHelpers';
import {
	NOTICES_REFUSED,
	type OrganizationNotice,
	organizationNoticesQueryOptions,
} from '@/features/notifications/organizationNotices';
import { getSystemStatusQueryOptions } from '@/features/notifications/queries';
import { getOrganizationTargets } from '@/features/organizations/lib/organizationTargets';
import { upgradeScheduleQueryOptions, upgradesOnAt } from '@/features/upgrades/queries';
import { useCloudAuth } from '@/hooks/useAuth';
import { useNow } from '@/hooks/useNow';
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';

/** All notifications from the central-manager `SystemStatus` table. */
export function useNotifications() {
	return useQuery(getSystemStatusQueryOptions());
}

export interface NoticeOrganization {
	id: string;
	name: string;
}

/**
 * The bell, the banner and the live sockets read this many organizations at most: the one in the URL, then the first
 * by name. The notifications page reads every membership, and a list nothing on screen observes does not poll.
 */
export const MAX_NOTICE_ORGANIZATIONS = 10;

/** Central manager's producer of monthly-cycle notices, which it delivers only while the mode covers the cycle. */
const UPGRADE_CYCLE_SOURCE = 'upgrade-cycle';

type NoticeScope = 'bounded' | 'all';

/**
 * The organizations whose notices the signed-in user reads: every membership, not only the organization in the URL,
 * since central manager's notice email links to `/#/notifications`, which names none. A membership that needs an
 * OAuth sign-in first is left out: central manager refuses its reads until then.
 */
export function useNoticeOrganizations(
	scope: NoticeScope = 'bounded',
): { userId: string | null; organizations: NoticeOrganization[]; total: number; locked: number } {
	const { user } = useCloudAuth();
	const { organizationId: current } = useParams({ strict: false }) as { organizationId?: string };
	return useMemo(() => {
		const userId = user?.id ?? '';
		if (!userId) { return { userId: null, organizations: [], total: 0, locked: 0 }; }
		const targets = getOrganizationTargets(user);
		const organizations = targets.filter((target) => !target.locked).map(({ id, name }) => ({ id, name }));
		const total = organizations.length;
		const locked = targets.length - total;
		if (scope === 'all') { return { userId, organizations, total, locked }; }
		const inUrl = organizations.find(({ id }) => id === current);
		const bounded = inUrl
			? [inUrl, ...organizations.filter((organization) => organization !== inUrl)]
			: organizations;
		return { userId, organizations: bounded.slice(0, MAX_NOTICE_ORGANIZATIONS), total, locked };
	}, [user, scope, current]);
}

const combineLists = (results: UseQueryResult<OrganizationNotice[] | null | typeof NOTICES_REFUSED>[]) => ({
	lists: results.map((result) => (result.data === NOTICES_REFUSED ? null : result.data)),
	// An answer to show from: a list, as read now or last, or the 404 of a central manager with no notices route.
	usable: results.filter((result) => Array.isArray(result.data) || result.data === null).length,
	refused: results.filter((result) => result.data === NOTICES_REFUSED).length,
	erroredAt: results.map((result) => result.isError),
	fetchingAt: results.map((result) => result.isFetching),
	// A read paused offline is still waiting, not an empty answer.
	loading: results.some((result) => result.isPending && result.fetchStatus !== 'idle'),
	unanswered: results.some((result) => result.data === undefined && !result.isError),
	failed: results.some((result) => result.isError && result.data === undefined),
	stale: results.some((result) => result.isError && result.data !== undefined),
	retrying: results.some((result) => result.isError && result.isFetching),
	retry: () => retryFailed(results),
});

/** Reads the failed queries again, joining any read of them already out. */
function retryFailed(results: Pick<UseQueryResult, 'isError' | 'refetch'>[]) {
	for (const result of results) {
		if (result.isError) { void result.refetch({ cancelRefetch: false }); }
	}
}

const scheduleAnswers = (results: UseQueryResult<Parameters<typeof upgradesOnAt>[0]>[]) => ({
	answers: results.map((result) => ({
		schedule: result.data,
		updatedAt: result.dataUpdatedAt,
		knownOff: result.data === null && !result.isError,
		failed: result.isError,
		fetching: result.isFetching,
	})),
	retrying: results.some((result) => result.isError && result.isFetching),
	retry: () => retryFailed(results),
});

/** Each organization's notices: undefined while loading or failed, null where central manager has no notices route. */
export function useOrganizationNoticeLists(scope: NoticeScope = 'bounded') {
	const { userId, organizations, total, locked } = useNoticeOrganizations(scope);
	const lists = useQueries({
		queries: organizations.map((organization) => organizationNoticesQueryOptions(userId ?? '', organization.id)),
		combine: combineLists,
	});
	return { userId, organizations, total, locked, ...lists };
}

/** What a surface may say about the notices it shows, besides the notices themselves. */
export interface NoticesState {
	notices: Notice[];
	/** Nothing to show yet, and a first read is still out. */
	isLoading: boolean;
	/** A first read is still out, whatever is already shown. */
	loading: boolean;
	/** Some source (global notices or an organization's) failed with nothing read from it yet. */
	failed: boolean;
	/** Some source failed to refresh and shows what it read before. */
	stale: boolean;
	/** Every source answered and none failed: an empty list is the truth. */
	settled: boolean;
	/**
	 * The organizations read, of all the user's memberships. Not read: those past the bell's bound (`beyond`), and those
	 * this sign-in may not read (`unreadable`: one that needs its single sign-on first, or one central manager refused).
	 */
	coverage: { shown: number; total: number; beyond: number; unreadable: number };
	retry: () => void;
	retrying: boolean;
}

/**
 * Global notices and the member organizations' (`scope`), as the bell, the banner and the notifications page show
 * them. A monthly-cycle notice is dormant while its organization's automatic upgrades are off or not yet known, as
 * central manager stops delivering it then: the notifications page keeps it, the bell and the banner do not.
 */
export function useNotices(scope: NoticeScope = 'bounded'): NoticesState {
	const system = useNotifications();
	const {
		organizations,
		total,
		locked,
		lists,
		usable,
		refused,
		erroredAt,
		fetchingAt,
		loading,
		unanswered,
		failed,
		stale,
		retrying,
		retry,
	} = useOrganizationNoticeLists(scope);

	const now = useNow();
	// The schedule is read for an organization whose upgrade notice needs the Upgrades link, and, for the bell and the
	// banner (the bounded scope), whose cycle notice is active and so may be dormant.
	const gated = useMemo(
		() =>
			organizations
				.filter((_organization, index) =>
					lists[index]?.some((notice) =>
						// The bell and the banner show only active notices; the notifications page links ended ones too.
						(scope === 'all' || isActive(notice, now))
						&& ((isUpgradeNotice(notice) && !notice.url) || notice.source === UPGRADE_CYCLE_SOURCE)
					)
				)
				.map(({ id }) => id),
		[scope, organizations, lists, now],
	);
	const { answers: schedules, retrying: rereadingSchedules, retry: rereadSchedules } = useQueries({
		queries: gated.map((organizationId) => upgradeScheduleQueryOptions(organizationId)),
		combine: scheduleAnswers,
	});
	// A cycle notice hides while its organization's schedule is unanswered, so until it answers, an empty bell is not
	// known to be empty.
	const cycleGates = useMemo(
		() =>
			scope === 'bounded'
				? gated.map((organizationId, index) => ({ organizationId, index })).filter(({ organizationId }) =>
					lists[organizations.findIndex(({ id }) => id === organizationId)]?.some((notice) =>
						notice.source === UPGRADE_CYCLE_SOURCE && isActive(notice, now)
					)
				)
				: [],
		[scope, gated, lists, organizations, now],
	);
	// A current yes shows the notice and a clean no hides it; anything else (not read yet, failing, unreadable, or a yes
	// gone stale) hides it for a reason nobody knows yet.
	const unknownGates = cycleGates.filter(({ index }) =>
		!upgradesOnAt(schedules[index].schedule, schedules[index].updatedAt, now) && !schedules[index].knownOff
	);
	const gateFailed = unknownGates.some(({ index }) => schedules[index].failed);
	const gatePending = unknownGates.length > 0 && !gateFailed;

	const notices = useMemo(() => {
		const upgradesOn = new Set(
			gated.filter((_organizationId, index) =>
				upgradesOnAt(schedules[index].schedule, schedules[index].updatedAt, now)
			),
		);
		const fromOrganizations = organizations.flatMap((organization, index) =>
			(lists[index] ?? []).map((notice) =>
				fromOrganizationNotice(notice, organization.name, {
					dormant: scope === 'bounded' && notice.source === UPGRADE_CYCLE_SOURCE
						&& !upgradesOn.has(organization.id),
					upgradesPath: upgradesOn.has(organization.id) ? `/${organization.id}/upgrades` : null,
				})
			)
		);
		return [...(system.data ?? []).map(fromSystemStatus), ...fromOrganizations];
	}, [scope, system.data, organizations, lists, gated, schedules, now]);

	const systemFailed = system.isError && system.data === undefined;
	const anyLoading = system.isLoading || loading || gatePending;
	// A first read retried goes back to pending, which would swap the failure and its focused Retry for "Loading"; the
	// failure stays while the reads that Retry sent are out. Only a read with nothing to show is held: one that keeps what
	// it read before stays in error while it reads again, so it stays stale rather than becoming a failure.
	const [retryTargets, setRetryTargets] = useState<string[]>([]);
	const sawRetry = useRef(false);
	const fetchingIds = new Set([
		...(system.isFetching ? ['system'] : []),
		...organizations.filter((_organization, index) => fetchingAt[index]).map(({ id }) => `organization:${id}`),
		...gated.filter((_organizationId, index) => schedules[index].fetching).map((id) => `gate:${id}`),
	]);
	const holding = retryTargets.some((id) => fetchingIds.has(id));
	if (holding) { sawRetry.current = true; }
	useEffect(() => {
		if (retryTargets.length > 0 && !holding && sawRetry.current) {
			sawRetry.current = false;
			setRetryTargets([]);
		}
	}, [retryTargets, holding]);
	const retryingNow = (system.isError && system.isFetching) || retrying || rereadingSchedules;
	return {
		notices,
		// A list still loading holds the page back only while there is nothing else to show.
		isLoading: (system.isLoading || loading) && notices.length === 0 && !holding,
		loading: anyLoading && !holding,
		failed: failed || systemFailed || gateFailed || holding,
		stale: stale || (system.isError && system.data !== undefined),
		settled: !unanswered && !failed && system.data !== undefined && !systemFailed && !gatePending && !gateFailed,
		coverage: {
			shown: usable,
			total: total + locked,
			beyond: total - organizations.length,
			unreadable: locked + refused,
		},
		retry: () => {
			const unread = organizations.filter((_organization, index) => erroredAt[index] && lists[index] === undefined);
			const unanswered = gated.filter((_id, index) =>
				schedules[index].failed && schedules[index].schedule === undefined
			);
			setRetryTargets([
				...(systemFailed ? ['system'] : []),
				...unread.map(({ id }) => `organization:${id}`),
				...unanswered.map((id) => `gate:${id}`),
			]);
			retryFailed([system]);
			retry();
			rereadSchedules();
		},
		retrying: retryingNow || holding,
	};
}

/** The notices whose active window contains "now", dormant ones left out, with what may be said about them. */
export function useActiveNotices(): NoticesState & { active: Notice[] } {
	const state = useNotices();
	const now = useNow();
	const active = useMemo(
		() => state.notices.filter((notice) => !notice.dormant && isActive(notice, now)),
		[state.notices, now],
	);
	return { ...state, active };
}

/**
 * Active notices the user hasn't acknowledged — the source for the bell badge count and the
 * banner ("hey, look at me" surfaces).
 */
export function useUnackedActiveNotices(): Notice[] {
	const { active } = useActiveNotices();
	const acks = useNotificationAcks();
	return useMemo(() => active.filter((notice) => !acks.has(notice.ackKey)), [active, acks]);
}
