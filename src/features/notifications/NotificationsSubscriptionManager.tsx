import { openLiveSocket } from '@/features/notifications/liveSocket';
import { systemStatusQueryKey } from '@/features/notifications/queries';
import { queryClient } from '@/react-query/queryClient';
import { useEffect } from 'react';

/**
 * Subscribes to central-manager's `SystemStatus` table over Harper's automatic WebSocket endpoint and
 * refetches the notifications query on any change — "subscriptions, not polling" (#1259).
 *
 * It connects **anonymously by design** — SystemStatus is public-read broadcast content, so the banner
 * reaches signed-out users on the sign-in page too. (Note: CM's #483 anonymous-subscribe guard is scoped
 * to `loadAsInstance = false` resources, which SystemStatus is not, so this permissiveness is by
 * omission — intentional here, not a leak.) Mounted once from the cloud root (StudioCloud), which never
 * unmounts. The reconnect and backoff rules are `openLiveSocket`'s.
 *
 * Covered by NotificationsSubscriptionManager.test.tsx (fake timers + a stub WebSocket).
 */
export function NotificationsSubscriptionManager() {
	useEffect(
		() =>
			openLiveSocket(
				'/SystemStatus',
				// Any table change arrives as a message; refetch the canonical list.
				() => void queryClient.invalidateQueries({ queryKey: systemStatusQueryKey }),
				'SystemStatus',
			),
		[],
	);

	return null;
}
