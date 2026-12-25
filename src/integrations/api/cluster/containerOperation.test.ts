import { describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn(async () => ({ data: {} })));
vi.mock('@/config/apiClient', () => ({ apiClient: { post } }));

const { clusterContainerOperation } = await import('./containerOperation');

describe(clusterContainerOperation, () => {
	it('sends a batch size with a drained restart', async () => {
		await clusterContainerOperation({
			clusterId: 'clu-1',
			action: 'restart',
			safeMode: false,
			strategy: 'drained',
			batchSize: 2,
		});
		expect(post).toHaveBeenLastCalledWith('/Cluster/clu-1/container/restart', {
			safeMode: false,
			strategy: 'drained',
			batchSize: 2,
		});
	});

	it('never sends one with another strategy, which central manager refuses', async () => {
		await clusterContainerOperation({ clusterId: 'clu-1', action: 'restart', strategy: 'rolling', batchSize: 2 });
		expect(post).toHaveBeenLastCalledWith('/Cluster/clu-1/container/restart', { strategy: 'rolling' });
	});
});
