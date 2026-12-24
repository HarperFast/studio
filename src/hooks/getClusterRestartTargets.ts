import { getInstanceClient } from '@/config/getInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { getClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { Cluster, Instance } from '@/integrations/api/api.patch';
import { getOperationsUrlForInstance } from '@/lib/urls/getOperationsUrlForInstance';
import type { AxiosInstance } from 'axios';

export interface ClusterRestartTarget {
	instance: Instance;
	instanceClient: AxiosInstance;
}

export interface ClusterRestartTargets {
	allInstances: Instance[];
	targets: ClusterRestartTarget[];
}

/**
 * Each RUNNING instance with an address, in the order a rolling restart visits them.
 * One without an address is skipped: Studio treats it as not reachable yet.
 */
export function restartableInstances(cluster: Cluster | undefined): Instance[] {
	return (cluster?.instances ?? [])
		.filter(instance => instance.status === 'RUNNING' && getOperationsUrlForInstance(instance))
		.reverse();
}

export function clusterRestartTargets(cluster: Cluster | undefined): ClusterRestartTarget[] {
	const clusterUsesFabricConnect = !!cluster && authStore.checkForFabricConnect(cluster.id);
	return restartableInstances(cluster).map(instance => ({
		instance,
		instanceClient: getInstanceClient({
			id: instance.id,
			forceFabricConnect: clusterUsesFabricConnect,
			operationsUrl: getOperationsUrlForInstance(instance),
		}),
	}));
}

export async function getClusterRestartTargets(clusterId: string): Promise<ClusterRestartTargets> {
	const cluster = await getClusterInfo(clusterId);
	return { allInstances: cluster?.instances ?? [], targets: clusterRestartTargets(cluster) };
}
