import { useOrganizationNoticeLists } from '@/features/notifications/hooks';
import { openLiveSocket } from '@/features/notifications/liveSocket';
import { organizationNoticesQueryKey } from '@/features/notifications/organizationNotices';
import { queryClient } from '@/react-query/queryClient';
import { useEffect } from 'react';

// The socket opens with up to 50 notices, one message each; one read answers the whole burst.
const REFETCH_DELAY_MS = 250;

/**
 * Keeps an authenticated socket to `/OrganizationNotification/?organizationId=` for each organization whose notices
 * answered (of the bell's `MAX_NOTICE_ORGANIZATIONS`), and refetches that organization's list on any message. The message is only a signal: the REST list stays
 * the one source of truth, since the socket never reports a deletion. Central manager refuses the socket to an API
 * token; the browser's CM session cookie is what signs it in. Mounted at the cloud root beside the SystemStatus
 * subscription.
 */
export function OrganizationNoticesSubscriptions() {
	const { userId, organizations, lists } = useOrganizationNoticeLists();
	if (!userId) { return null; }
	const live = organizations.filter((_organization, index) => Array.isArray(lists[index]));
	return live.map((organization) => (
		<OrganizationNoticeSocket key={`${userId}:${organization.id}`} userId={userId} organizationId={organization.id} />
	));
}

function OrganizationNoticeSocket({ userId, organizationId }: { userId: string; organizationId: string }) {
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const close = openLiveSocket(
			`/OrganizationNotification/?organizationId=${encodeURIComponent(organizationId)}`,
			() => {
				// A read already scheduled starts after this message arrived, so it covers it too.
				if (timer) { return; }
				timer = setTimeout(() => {
					timer = undefined;
					void queryClient.invalidateQueries({
						queryKey: organizationNoticesQueryKey(userId, organizationId),
						exact: true,
					});
				}, REFETCH_DELAY_MS);
			},
			'OrganizationNotification',
		);
		return () => {
			clearTimeout(timer);
			close();
		};
	}, [userId, organizationId]);
	return null;
}
