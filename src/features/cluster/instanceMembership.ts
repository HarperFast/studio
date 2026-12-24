import { isBeingUpdated } from '@/components/ui/utils/badgeStatus';
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { Cluster, Instance } from '@/integrations/api/api.patch';
import { queryClient } from '@/react-query/queryClient';
import { getClusterInfoQueryOptions } from './queries/getClusterInfoQuery';

export type InstanceMembership = 'member' | 'gone' | 'unknown';

/**
 * Whether the cluster lists this instance, by the Instances list's rule: central manager keeps a removed instance in
 * the cluster's details with a deleted status. `unknown` while the cluster isn't read, or a change to it could still
 * be adding instances.
 */
export function instanceMembership(cluster: Cluster | undefined, instanceId: string): InstanceMembership {
	const instance = cluster?.instances?.find((candidate) => candidate.id === instanceId);
	if (instance) {
		return instance.status && deletedClusterStatuses.includes(instance.status) ? 'gone' : 'member';
	}
	return !cluster?.instances || isBeingUpdated(cluster.status) || cluster.workflowId ? 'unknown' : 'gone';
}

/**
 * For a route guard, whose cached cluster can predate the instance: any answer but `member` comes from a fresh read,
 * and is `unknown` when that read fails.
 */
export async function readInstanceMembership(
	cached: Cluster | undefined,
	{ clusterId, instanceId }: { clusterId: string; instanceId: string },
): Promise<{ membership: InstanceMembership; instance: Instance | undefined }> {
	const cluster = instanceMembership(cached, instanceId) === 'member'
		? cached
		: await queryClient.fetchQuery(getClusterInfoQueryOptions(clusterId)).catch(() => undefined);
	return {
		membership: instanceMembership(cluster, instanceId),
		instance: cluster?.instances?.find((candidate) => candidate.id === instanceId),
	};
}
