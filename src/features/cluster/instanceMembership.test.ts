import type { Cluster } from '@/integrations/api/api.patch';
import { queryClient } from '@/react-query/queryClient';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const { instanceMembership, readInstanceMembership } = await import('./instanceMembership');

function clusterWith(overrides: Partial<Cluster>): Cluster {
	return { id: 'clu-1', status: 'RUNNING', instances: [{ id: 'ins-1', status: 'RUNNING' }], ...overrides } as Cluster;
}

afterEach(() => {
	queryClient.clear();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe(instanceMembership, () => {
	it.each(['RUNNING', 'STOPPED', 'FAILED', 'CLONE_PENDING', undefined])(
		'counts a listed instance as a member, with status %s',
		(status) => {
			expect(instanceMembership(clusterWith({ instances: [{ id: 'ins-1', status }] as never }), 'ins-1')).toBe(
				'member',
			);
		},
	);

	it.each(['TERMINATING', 'TERMINATED', 'REMOVED'])(
		'counts one central manager keeps as %s as gone, even mid-update',
		(status) => {
			const instances = [{ id: 'ins-1', status }] as never;
			expect(instanceMembership(clusterWith({ status: 'UPDATING', instances }), 'ins-1')).toBe('gone');
		},
	);

	it.each(['RUNNING', 'STOPPED', 'PARTIAL', 'FAILED'])('counts an unlisted one as gone in a %s cluster', (status) => {
		expect(instanceMembership(clusterWith({ status }), 'ins-9')).toBe('gone');
	});

	it('counts an unlisted one as gone in a cluster left with no instances', () => {
		expect(instanceMembership(clusterWith({ instances: [] }), 'ins-9')).toBe('gone');
	});

	it.each<[string, Cluster | undefined]>([
		['the cluster has not loaded', undefined],
		['its instances were not read', clusterWith({ instances: undefined })],
		['the cluster is being built', clusterWith({ status: 'PROVISIONING' })],
		['the cluster is being updated', clusterWith({ status: 'UPDATING' })],
		['a change holds the cluster', clusterWith({ workflowId: 'wf-1' })],
	])("can't tell about an unlisted one while %s", (_, cluster) => {
		expect(instanceMembership(cluster, 'ins-9')).toBe('unknown');
	});
});

describe(readInstanceMembership, () => {
	const params = { clusterId: 'clu-1', instanceId: 'ins-2' };
	const grown = clusterWith({ instances: [{ id: 'ins-1' }, { id: 'ins-2' }] as never });

	function cached(cluster: Cluster, updatedAt = Date.now()) {
		queryClient.setQueryData(['clu-1'], cluster, { updatedAt });
		return cluster;
	}

	it('takes a cached member without reading again, however old', async () => {
		await expect(readInstanceMembership(cached(grown, Date.now() - 60_000), params)).resolves.toEqual({
			membership: 'member',
			instance: { id: 'ins-2' },
		});
		expect(get).not.toHaveBeenCalled();
	});

	it('finds an instance added since the cluster was cached, however recently', async () => {
		get.mockResolvedValue({ data: grown });
		await expect(readInstanceMembership(cached(clusterWith({})), params)).resolves.toEqual({
			membership: 'member',
			instance: { id: 'ins-2' },
		});
	});

	it('calls it gone once a fresh read agrees', async () => {
		get.mockResolvedValue({ data: clusterWith({}) });
		await expect(readInstanceMembership(cached(clusterWith({})), params)).resolves.toMatchObject({
			membership: 'gone',
		});
		expect(get).toHaveBeenCalledTimes(1);
	});

	it('gives no instance to connect to for one that was removed', async () => {
		const instances = [{ id: 'ins-2', status: 'TERMINATED' }] as never;
		get.mockResolvedValue({ data: clusterWith({ instances }) });
		await expect(readInstanceMembership(cached(clusterWith({ instances })), params)).resolves.toEqual({
			membership: 'gone',
			instance: undefined,
		});
	});

	it("can't tell when that read fails", async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		get.mockRejectedValue(new Error('unreachable'));
		await expect(readInstanceMembership(cached(clusterWith({})), params)).resolves.toMatchObject({
			membership: 'unknown',
		});
	});
});
