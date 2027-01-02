/** @vitest-environment jsdom */
import type { Instance, LocalUser } from '@/integrations/api/api.patch';
import { isCancelledError, type QueryKey } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { onInstanceLogoutSubmit } = vi.hoisted(() => ({ onInstanceLogoutSubmit: vi.fn() }));
vi.mock('@/integrations/api/instance/auth/onInstanceLogoutSubmit', () => ({ onInstanceLogoutSubmit }));

// Imported after jsdom localStorage exists — the store snapshots it in its constructor.
const { authStore } = await import('@/features/auth/store/authStore');
const { signOutOfInstance } = await import('@/features/cluster/signOutOfInstance');
const { queryClient } = await import('@/react-query/queryClient');
const { getClusterInfoQueryOptions } = await import('@/features/cluster/queries/getClusterInfoQuery');
const { getInstanceInfoQueryOptions } = await import('@/features/cluster/queries/getInstanceInfoQuery');

const user = { username: 'admin' } as LocalUser;

const cached = (queryKey: QueryKey) => queryClient.getQueryCache().find({ queryKey, exact: true }) !== undefined;

function makeInstance(id: string, fqdn: string): Instance {
	return {
		id,
		clusterId: 'clu-1',
		instanceFqdn: fqdn,
		operationsApiPort: 9925,
		operationsApiSecure: true,
	} as Instance;
}

function loggedOut() {
	return onInstanceLogoutSubmit.mock.calls.map(([{ entityId, instanceClient }]) => ({
		entityId,
		baseURL: (instanceClient as AxiosInstance).defaults.baseURL,
	}));
}

describe('signOutOfInstance', () => {
	beforeEach(() => {
		onInstanceLogoutSubmit.mockResolvedValue({ message: 'Logout successful' });
	});

	afterEach(() => {
		vi.resetAllMocks();
		// Reset the singleton store's state between tests.
		for (const id of ['ins-a', 'ins-b', 'clu-1']) {
			authStore.signOutLocally(id);
		}
		localStorage.clear();
		queryClient.clear();
	});

	it("drops what was read through the instance's and the cluster's sign-in, and nothing else (#1993)", async () => {
		const dropped: QueryKey[] = [['ins-a', 'get_components'], ['get_status', 'ins-a'], ['clu-1', 'describe_all']];
		const kept: QueryKey[] = [['ins-b', 'get_components'], ['get_status', 'ins-b']];
		for (const queryKey of [...dropped, ...kept]) {
			queryClient.setQueryData(queryKey, { read: 'before the sign-out' });
		}
		const records = [
			getClusterInfoQueryOptions('clu-1'),
			getInstanceInfoQueryOptions({ clusterId: 'clu-1', instanceId: 'ins-a' }),
		];
		for (const options of records) {
			await queryClient.fetchQuery({ ...options, queryFn: () => ({}) } as never);
		}
		kept.push(...records.map(({ queryKey }) => queryKey));

		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });

		expect(dropped.filter(cached)).toEqual([]);
		expect(kept.filter(cached)).toEqual(kept);
	});

	it('rejects a read still out at the sign-out, so its answer neither lands nor reaches its caller (#1993)', async () => {
		const queryKey = ['ins-a', 'get_components'];
		queryClient.setQueryData(queryKey, { entries: ['from the previous session'] });
		let answer!: (tree: { entries: string[] }) => void;
		const reload = queryClient.fetchQuery({
			queryKey,
			queryFn: () => new Promise<{ entries: string[] }>((resolve) => answer = resolve),
			staleTime: 0,
		});

		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });
		answer({ entries: ['read before the sign-out, answered after it'] });

		await expect(reload).rejects.toSatisfy(isCancelledError);
		expect(queryClient.getQueryData(queryKey)).toBeUndefined();
	});

	it('signs out the instance AND its cluster, but not sibling instances (#1320)', async () => {
		// Signing in to a cluster flags the cluster and all of its instances as authenticated
		// (see useClusterInstanceSignIn) — recreate that state.
		authStore.setUserForIdAndKey('clu-1', 'https://cluster.example.com:9925/', user);
		authStore.setUserForIdAndKey('ins-a', 'https://node-a.example.com:9925/', user);
		authStore.setUserForIdAndKey('ins-b', 'https://node-b.example.com:9925/', user);

		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });

		expect(loggedOut()).toEqual([{ entityId: 'ins-a', baseURL: 'https://node-a.example.com:9925/' }]);
		expect(authStore.getConnectionById('ins-a').user).toBeNull();
		expect(authStore.getConnectionById('clu-1').user).toBeNull();
		expect(authStore.getConnectionById('ins-b').user).toBe(user);
		// The persisted potentially-authenticated flags drive reloads on the next visit; the
		// cluster's must be gone or it retries the dead session and hits "Must login".
		expect(authStore.getOperationsUrl('clu-1')).toBeUndefined();
		expect(authStore.getOperationsUrl('ins-a')).toBeUndefined();
		expect(authStore.getOperationsUrl('ins-b')).toBe('https://node-b.example.com:9925/');
	});

	it("clears the cluster's stored credentials and Fabric Connect flag", async () => {
		authStore.flagForBasicAuth('clu-1', { username: 'admin', password: 'pw' });
		authStore.flagForFabricConnect('clu-1', true);

		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });

		expect(authStore.checkForBasicAuth('clu-1')).toBeUndefined();
		expect(authStore.checkForFabricConnect('clu-1')).toBe(false);
	});

	it('clears local state for the instance and cluster even when the server-side logout fails', async () => {
		authStore.setUserForIdAndKey('clu-1', 'https://cluster.example.com:9925/', user);
		authStore.setUserForIdAndKey('ins-a', 'https://node-a.example.com:9925/', user);
		authStore.flagForBasicAuth('ins-a', { username: 'admin', password: 'pw' });
		onInstanceLogoutSubmit.mockRejectedValue(new Error('network down'));

		// Resolves despite the failed POST — a failed logout must not leave stale flags/credentials.
		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });

		expect(authStore.getConnectionById('ins-a').user).toBeNull();
		expect(authStore.getConnectionById('clu-1').user).toBeNull();
		expect(authStore.checkForBasicAuth('ins-a')).toBeUndefined();
	});

	it("logs out over the instance's own connection while the cluster is reached through the proxy (#1974)", async () => {
		authStore.flagForFabricConnect('clu-1', true);
		authStore.setUserForIdAndKey('ins-a', 'https://node-a.example.com:9925/', user);

		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });

		expect(loggedOut()).toEqual([{ entityId: 'ins-a', baseURL: 'https://node-a.example.com:9925/' }]);
		expect(authStore.checkForFabricConnect('clu-1')).toBe(false);
	});

	it('posts nothing for an instance reached through the proxy, and still signs it and its cluster out (#1974)', async () => {
		authStore.flagForFabricConnect('ins-a', true);
		authStore.setUserForIdAndKey('ins-a', 'https://node-a.example.com:9925/', user);
		authStore.setUserForIdAndKey('clu-1', 'https://cluster.example.com:9925/', user);

		await signOutOfInstance({ instance: makeInstance('ins-a', 'node-a.example.com') });

		expect(onInstanceLogoutSubmit).not.toHaveBeenCalled();
		expect(authStore.checkForFabricConnect('ins-a')).toBe(false);
		expect(authStore.getConnectionById('ins-a').user).toBeNull();
		expect(authStore.getConnectionById('clu-1').user).toBeNull();
	});
});
