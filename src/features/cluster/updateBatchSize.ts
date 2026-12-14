import type { Cluster } from '@/integrations/api/api.patch';

/**
 * The widest batch central manager admits for a version or record-lock update: half the cluster's RUNNING instances,
 * and one on a sharded cluster, where a batch could hold every owner of a shard. Central manager decides again when
 * the update starts, so this only keeps the choice to values it should take.
 */
export function maxUpdateBatchSize(cluster: Pick<Cluster, 'instances' | 'sharding'>): number {
	const instances = cluster.instances ?? [];
	if (cluster.sharding || instances.some((instance) => Number.isInteger(instance.shard))) {
		return 1;
	}
	const running = instances.filter((instance) => instance.status === 'RUNNING').length;
	return Math.max(1, Math.floor(running / 2));
}

/** The request field: absent at one at a time, so the request is what it was before batches. */
export function batchSizeField(batchSize: number | undefined): { batchSize?: number } {
	return batchSize && batchSize > 1 ? { batchSize } : {};
}
