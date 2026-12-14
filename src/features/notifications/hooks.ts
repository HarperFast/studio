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
import { upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import { useCloudAuth } from '@/hooks/useAuth';
import { useNow } from '@/hooks/useNow';
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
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
 * The organizations whose notices the signed-in user reads: every membership, not only the organization in the URL,
 * since central manager's notice email links to `/#/notifications`, which names none. A membership that needs an
 * OAuth sign-in first is left out: central manager refuses its reads until then.
 */
export function useNoticeOrganizations(): { userId: string | null; organizations: NoticeOrganization[] } {
	const { user } = useCloudAuth();
	return useMemo(() => {
		const userId = user?.id ?? '';
		if (!userId) { return { userId: null, organizations: [] }; }
		const organizations = getOrganizationTargets(user)
			.filter((target) => !target.locked)
			.map(({ id, name }) => ({ id, name }));
		return { userId, organizations };
	}, [user]);
}

const dataOf = <T>(results: UseQueryResult<T>[]) => results.map((result) => result.data);

/** Each organization's notices: undefined while loading or failed, null where central manager has no notices route. */
export function useOrganizationNoticeLists(): {
	userId: string | null;
	organizations: NoticeOrganization[];
	lists: (OrganizationNotice[] | null | undefined)[];
} {
	const { userId, organizations } = useNoticeOrganizations();
	const lists = useQueries({
		queries: organizations.map((organization) => organizationNoticesQueryOptions(userId ?? '', organization.id)),
		combine: dataOf<OrganizationNotice[] | null>,
	});
	return { userId, organizations, lists };
}

/**
 * Global notices and every member organization's, as the bell, the banner and the notifications page show them. An
 * upgrade notice links to its organization's Upgrades page only while that page is on.
 */
export function useNotices(): { notices: Notice[]; isLoading: boolean } {
	const { data: system, isLoading } = useNotifications();
	const { organizations, lists } = useOrganizationNoticeLists();

	const needUpgradesLink = useMemo(
		() =>
			organizations
				.filter((_organization, index) => lists[index]?.some((notice) => !notice.url && isUpgradeNotice(notice)))
				.map(({ id }) => id),
		[organizations, lists],
	);
	const upgradesOn = useQueries({
		queries: needUpgradesLink.map((organizationId) => upgradeScheduleQueryOptions(organizationId)),
		combine: dataOf,
	});

	const notices = useMemo(() => {
		const upgradesPathOf = new Map(
			needUpgradesLink.map((organizationId, index) => [
				organizationId,
				upgradesOn[index] ? `/${organizationId}/upgrades` : null,
			]),
		);
		const fromOrganizations = organizations.flatMap((organization, index) =>
			(lists[index] ?? []).map((notice) =>
				fromOrganizationNotice(notice, organization.name, upgradesPathOf.get(organization.id) ?? null)
			)
		);
		return [...(system ?? []).map(fromSystemStatus), ...fromOrganizations];
	}, [system, organizations, lists, needUpgradesLink, upgradesOn]);

	return { notices, isLoading };
}

/** Notices whose active window currently contains "now". */
export function useActiveNotices(): Notice[] {
	const { notices } = useNotices();
	const now = useNow();
	return useMemo(() => notices.filter((notice) => isActive(notice, now)), [notices, now]);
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
