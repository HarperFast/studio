import type { Cluster, Instance } from '@/integrations/api/api.patch';

/**
 * The widest batch central manager admits: half the instances that serve, and one on a sharded cluster, where a batch
 * could hold every owner of a shard. Central manager decides again when the update or restart starts, so this only
 * keeps the choice to values it should take.
 */
export function maxBatchSize(
	cluster: Pick<Cluster, 'instances' | 'sharding'>,
	serves: (instance: Instance) => boolean,
): number {
	const instances = cluster.instances ?? [];
	if (cluster.sharding || instances.some((instance) => Number.isInteger(instance.shard))) {
		return 1;
	}
	return Math.max(1, Math.floor(instances.filter(serves).length / 2));
}

/** A version update counts every RUNNING instance, in safe mode or not. */
export function maxUpdateBatchSize(cluster: Pick<Cluster, 'instances' | 'sharding'>): number {
	return maxBatchSize(cluster, (instance) => instance.status === 'RUNNING');
}

/** Absent at one at a time, so a central manager without batches still takes the request. */
export function batchSizeField(batchSize: number | undefined): { batchSize?: number } {
	return batchSize && batchSize > 1 ? { batchSize } : {};
}
