import { apiClient } from '@/config/apiClient';
import { SystemStatusNotification } from '@/integrations/api/api.patch';
import { queryOptions } from '@tanstack/react-query';

// The central-manager `SystemStatus` resource isn't in the generated OpenAPI types yet, so the URL is
// cast (same approach as getCurrentUser / generateApiToken).
export const systemStatusQueryKey = ['system-status'] as const;

export async function fetchSystemStatus(): Promise<SystemStatusNotification[]> {
	const { data } = await apiClient.get('/SystemStatus/' as '/Cluster/');
	if (!Array.isArray(data)) { throw new Error("The notifications answer wasn't a list."); }
	const notices = (data as unknown[]).filter(isShowable);
	// Notices that all fail the check are a broken answer, not an empty one.
	if (data.length > 0 && notices.length === 0) { throw new Error('None of the notifications could be read.'); }
	return notices;
}

const isInstant = (value: unknown) => value == null || typeof value === 'string' || typeof value === 'number';

/** A global notice Studio can render: every field it reads has the type it reads it as. */
function isShowable(notice: unknown): notice is SystemStatusNotification {
	if (typeof notice !== 'object' || notice === null) { return false; }
	const { id, message, type, url, startAt, endAt } = notice as Record<string, unknown>;
	return typeof id === 'string' && typeof message === 'string' && (type == null || typeof type === 'string')
		&& (url == null || typeof url === 'string') && isInstant(startAt) && isInstant(endAt);
}

export function getSystemStatusQueryOptions() {
	return queryOptions({
		queryKey: systemStatusQueryKey,
		queryFn: fetchSystemStatus,
		// Live updates arrive over the WebSocket subscription (NotificationsSubscriptionManager); this
		// long interval is only a backstop for when the socket is unavailable.
		refetchInterval: 60_000,
		staleTime: 30_000,
	});
}
