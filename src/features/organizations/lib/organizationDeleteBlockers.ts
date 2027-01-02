export const TERMINATE_CLUSTERS_FIRST = "Terminate this organization's clusters first";
export const UNTIL_CLUSTERS_TERMINATED = "It can't be deleted until every one of them has finished terminating.";

/**
 * The clusters central manager refuses an organization delete over: `Organization.delete` answers 403 while any of them
 * is not TERMINATED, unless the request sets `force`, which Studio never does. A FAILED cluster counts even once torn
 * down, and so does a TERMINATING one.
 */
export function clustersBlockingDelete<T extends { status?: string }>(clusters: readonly T[] | null | undefined): T[] {
	return (clusters ?? []).filter((cluster) => cluster.status !== 'TERMINATED');
}
