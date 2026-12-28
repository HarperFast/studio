import { apiClient } from '@/config/apiClient';
import { Cluster } from '@/integrations/api/api.patch';
import { nextObservationStamp, syncRestartsFromCluster } from '@/lib/restart/restartTracker';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { QueryClient, queryOptions, useQuery } from '@tanstack/react-query';

const answeredReadRequestedAt = new Map<string, number>();
// A pending save asks only about reads since itself, and its page polls, so a pruned cluster just waits
// for its next read. Without the bound every cluster ever read stays for the life of the tab.
const READ_WATERMARK_HORIZON_MS = 10 * 60_000;

/** Notes when the newest answered read of a cluster was requested, which says more than when it landed. */
export function recordClusterRead(clusterId: string, requestedAt: number) {
	for (const [id, at] of answeredReadRequestedAt) {
		if (at < requestedAt - READ_WATERMARK_HORIZON_MS) {
			answeredReadRequestedAt.delete(id);
		}
	}
	answeredReadRequestedAt.set(clusterId, Math.max(requestedAt, answeredReadRequestedAt.get(clusterId) ?? -Infinity));
}

export function forgetClusterReadsForTests() {
	answeredReadRequestedAt.clear();
}

export function clusterReadRequestedSince(clusterId: string, since: number): boolean {
	return (answeredReadRequestedAt.get(clusterId) ?? -Infinity) >= since;
}

/** The cluster record, read without telling anything else it was read: for a check that publishes nothing. */
export async function fetchClusterRecord(clusterId: string) {
	const { data } = await apiClient.get(`/Cluster/${clusterId}` as '/Cluster/{id}');
	return data as Cluster;
}

export async function getClusterInfo(clusterId: string) {
	const requestedAt = nextObservationStamp();
	const data = await fetchClusterRecord(clusterId);
	syncRestartsFromCluster(data, requestedAt);
	recordClusterRead(clusterId, requestedAt);
	return data;
}

/**
 * Flip `resetPassword` off on the cached cluster once admin setup has completed server-side.
 * Cancels any in-flight poll first so it can't overwrite the flag after we set it.
 */
export async function markClusterPasswordSet(queryClient: QueryClient, clusterId: string) {
	const { queryKey } = getClusterInfoQueryOptions(clusterId);
	await queryClient.cancelQueries({ queryKey, exact: true });
	queryClient.setQueryData<Cluster>(
		queryKey,
		(cluster) => cluster && { ...cluster, resetPassword: false },
	);
}

export function getClusterInfoQueryOptions(clusterId?: string | false, refetch?: boolean | number) {
	return queryOptions({
		queryKey: [clusterId],
		queryFn: () => getClusterInfo(clusterId as string),
		retry: false,
		staleTime: 1_900,
		enabled: !!clusterId,
		meta: { keptOnEntitySignOut: true },
		// A cluster the user can't read answers 403 on every poll — stop the timer
		// rather than retrying it every 10s for the life of the page.
		refetchInterval: pollUnlessForbidden(
			refetch
				? refetch === true
					? 10_000
					: refetch
				: undefined,
		),
	});
}

/** The cluster record for a page that already knows its id; mockable per test file. */
export function useClusterInfo(clusterId?: string | false) {
	return useQuery(getClusterInfoQueryOptions(clusterId));
}
