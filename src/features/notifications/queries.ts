import { apiClient } from '@/config/apiClient';
import { SystemStatusNotification } from '@/integrations/api/api.patch';
import { queryOptions } from '@tanstack/react-query';

// The central-manager `SystemStatus` resource isn't in the generated OpenAPI types yet, so the URL is
// cast (same approach as getCurrentUser / generateApiToken).
export const systemStatusQueryKey = ['system-status'] as const;

export async function fetchSystemStatus(): Promise<SystemStatusNotification[]> {
	const { data } = await apiClient.get('/SystemStatus/' as '/Cluster/');
	// Not a list (a proxy's page) is a failed read, not "no notices"; an entry Studio can't show is skipped.
	if (!Array.isArray(data)) { throw new Error("The notifications answer wasn't a list."); }
	return (data as unknown[]).filter((notice): notice is SystemStatusNotification => {
		if (typeof notice !== 'object' || notice === null) { return false; }
		const { id, message, type } = notice as Record<string, unknown>;
		return typeof id === 'string' && typeof message === 'string' && (type == null || typeof type === 'string');
	});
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
