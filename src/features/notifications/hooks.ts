import { useNotificationAcks } from '@/features/notifications/acks';
import {
	fromOrganizationNotice,
	fromSystemStatus,
	isUpgradeNotice,
	type Notice,
} from '@/features/notifications/notices';
import { isActive } from '@/features/notifications/notificationHelpers';
import { type OrganizationNotice, organizationNoticesQueryOptions } from '@/features/notifications/organizationNotices';
import { getSystemStatusQueryOptions } from '@/features/notifications/queries';
import { getOrganizationTargets } from '@/features/organizations/lib/organizationTargets';
import { upgradeScheduleQueryOptions, upgradesOnAt } from '@/features/upgrades/queries';
import { useCloudAuth } from '@/hooks/useAuth';
import { useNow } from '@/hooks/useNow';
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useMemo } from 'react';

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
): { userId: string | null; organizations: NoticeOrganization[] } {
	const { user } = useCloudAuth();
	const { organizationId: current } = useParams({ strict: false }) as { organizationId?: string };
	return useMemo(() => {
		const userId = user?.id ?? '';
		if (!userId) { return { userId: null, organizations: [] }; }
		const organizations = getOrganizationTargets(user)
			.filter((target) => !target.locked)
			.map(({ id, name }) => ({ id, name }));
		if (scope === 'all') { return { userId, organizations }; }
		const inUrl = organizations.find(({ id }) => id === current);
		const bounded = inUrl
			? [inUrl, ...organizations.filter((organization) => organization !== inUrl)]
			: organizations;
		return { userId, organizations: bounded.slice(0, MAX_NOTICE_ORGANIZATIONS) };
	}, [user, scope, current]);
}

const combineLists = (results: UseQueryResult<OrganizationNotice[] | null>[]) => ({
	lists: results.map((result) => result.data),
	// A read paused offline is still waiting, not an empty answer.
	loading: results.some((result) => result.isPending && result.fetchStatus !== 'idle'),
	failed: results.some((result) => result.isError && result.data === undefined),
});

const scheduleAnswers = (results: UseQueryResult<Parameters<typeof upgradesOnAt>[0]>[]) =>
	results.map((result) => ({ schedule: result.data, updatedAt: result.dataUpdatedAt }));

/** Each organization's notices: undefined while loading or failed, null where central manager has no notices route. */
export function useOrganizationNoticeLists(scope: NoticeScope = 'bounded'): {
	userId: string | null;
	organizations: NoticeOrganization[];
	lists: (OrganizationNotice[] | null | undefined)[];
	loading: boolean;
	/** Some organization's list failed and has nothing to show yet; its poll keeps trying. */
	failed: boolean;
} {
	const { userId, organizations } = useNoticeOrganizations(scope);
	const { lists, loading, failed } = useQueries({
		queries: organizations.map((organization) => organizationNoticesQueryOptions(userId ?? '', organization.id)),
		combine: combineLists,
	});
	return { userId, organizations, lists, loading, failed };
}

/**
 * Global notices and the member organizations' (`scope`), as the bell, the banner and the notifications page show
 * them. A monthly-cycle notice is dormant while its organization's automatic upgrades are off or not yet known, as
 * central manager stops delivering it then: the notifications page keeps it, the bell and the banner do not.
 */
export function useNotices(
	scope: NoticeScope = 'bounded',
): { notices: Notice[]; isLoading: boolean; failed: boolean } {
	const { data: system, isLoading: systemLoading } = useNotifications();
	const { organizations, lists, loading, failed } = useOrganizationNoticeLists(scope);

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
	const schedules = useQueries({
		queries: gated.map((organizationId) => upgradeScheduleQueryOptions(organizationId)),
		combine: scheduleAnswers,
	});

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
		return [...(system ?? []).map(fromSystemStatus), ...fromOrganizations];
	}, [scope, system, organizations, lists, gated, schedules, now]);

	// A list still loading holds the page back only while there is nothing else to show.
	return { notices, isLoading: (systemLoading || loading) && notices.length === 0, failed };
}

/** Notices whose active window currently contains "now", dormant ones left out. */
export function useActiveNotices(): Notice[] {
	const { notices } = useNotices();
	const now = useNow();
	return useMemo(() => notices.filter((notice) => !notice.dormant && isActive(notice, now)), [notices, now]);
}

/**
 * Active notices the user hasn't acknowledged — the source for the bell badge count and the
 * banner ("hey, look at me" surfaces).
 */
export function useUnackedActiveNotices(): Notice[] {
	const active = useActiveNotices();
	const acks = useNotificationAcks();
	return useMemo(() => active.filter((notice) => !acks.has(notice.ackKey)), [active, acks]);
}
