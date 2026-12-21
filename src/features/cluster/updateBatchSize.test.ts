import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import { batchSizeField, maxUpdateBatchSize } from './updateBatchSize';

function cluster(statuses: string[], extra: Partial<Cluster> = {}, instanceExtra: Partial<Instance> = {}) {
	return {
		instances: statuses.map((status, index) => ({ id: `ins-${index}`, status, ...instanceExtra }) as Instance),
		...extra,
	} as Cluster;
}

describe('maxUpdateBatchSize', () => {
	it('allows up to half the RUNNING instances, and never less than one', () => {
		expect(maxUpdateBatchSize(cluster([]))).toBe(1);
		expect(maxUpdateBatchSize(cluster(['RUNNING']))).toBe(1);
		expect(maxUpdateBatchSize(cluster(['RUNNING', 'RUNNING', 'RUNNING']))).toBe(1);
		expect(maxUpdateBatchSize(cluster(Array(4).fill('RUNNING')))).toBe(2);
		expect(maxUpdateBatchSize(cluster(Array(5).fill('RUNNING')))).toBe(2);
		expect(maxUpdateBatchSize(cluster(Array(12).fill('RUNNING')))).toBe(6);
	});

	it('counts only RUNNING instances', () => {
		expect(maxUpdateBatchSize(cluster(['RUNNING', 'RUNNING', 'RUNNING', 'FAILED', 'TERMINATED', 'UPDATING']))).toBe(1);
	});

	it('allows one at a time on a sharded cluster, read from the cluster or any instance', () => {
		const running = Array(12).fill('RUNNING');
		expect(maxUpdateBatchSize(cluster(running, { sharding: { shards: 3, minOwners: 2 } }))).toBe(1);
		expect(maxUpdateBatchSize(cluster(running, {}, { shard: 0 }))).toBe(1);
	});
});

describe('batchSizeField', () => {
	it('sends a batch size only when it is wider than one', () => {
		expect(batchSizeField(undefined)).toEqual({});
		expect(batchSizeField(1)).toEqual({});
		expect(batchSizeField(4)).toEqual({ batchSize: 4 });
	});
});
