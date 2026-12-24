/** @vitest-environment jsdom */
import { apiClient } from '@/config/apiClient';
import { defaultInstanceRouteUpOne } from '@/config/constants';
import { authStore } from '@/features/auth/store/authStore';
import type { Cluster, LocalUser } from '@/integrations/api/api.patch';
import { queryClient } from '@/react-query/queryClient';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	guardInstanceSignIn,
	redirectAwayFromInstanceSignInIfConnected,
	redirectAwayFromSignInIfConnected,
} from './routes';

const CLUSTER_ID = 'clu-1333';
const INSTANCE_ID = 'ins-1333';
const KEY = 'https://instance.example.com:9925/';
const user = { username: 'admin' } as LocalUser;
const TERMINATED_AT = '2026-08-13T00:00:00.000Z';

function setConnectedUser(id: string) {
	authStore.setUserForIdAndKey(id, KEY, user);
}

function clearConnection(id: string) {
	authStore.setUserForIdAndKey(id, KEY, null);
	authStore.flagForFabricConnect(id, false);
}

afterEach(() => {
	clearConnection(CLUSTER_ID);
	clearConnection(INSTANCE_ID);
	queryClient.clear();
	vi.restoreAllMocks();
	localStorage.clear();
});

describe('redirectAwayFromSignInIfConnected (cluster)', () => {
	it('shows the form (no redirect) when there is no connection', () => {
		expect(() => redirectAwayFromSignInIfConnected({ params: { clusterId: CLUSTER_ID } })).not.toThrow();
	});

	it('redirects away when already directly connected', () => {
		setConnectedUser(CLUSTER_ID);
		expect(() => redirectAwayFromSignInIfConnected({ params: { clusterId: CLUSTER_ID } })).toThrow();
	});

	it('shows the form when connected via Fabric Connect (so the user can sign in directly)', () => {
		setConnectedUser(CLUSTER_ID);
		authStore.flagForFabricConnect(CLUSTER_ID, true);
		expect(() => redirectAwayFromSignInIfConnected({ params: { clusterId: CLUSTER_ID } })).not.toThrow();
	});

	it('reads live auth state: a synchronously-cleared user does not redirect (the #1333 race)', () => {
		setConnectedUser(CLUSTER_ID);
		// Simulates "Direct Sign In" clearing the connection right before navigation. The router-context
		// snapshot would still hold the old user, but the live store does not — so we must not redirect.
		authStore.setUserForIdAndKey(CLUSTER_ID, KEY, null);
		expect(() => redirectAwayFromSignInIfConnected({ params: { clusterId: CLUSTER_ID } })).not.toThrow();
	});

	it('stays on the sign-in page of a terminated cluster even with a leftover direct connection', () => {
		setConnectedUser(CLUSTER_ID);
		expect(() =>
			redirectAwayFromSignInIfConnected({
				context: { cluster: { status: 'TERMINATED' } },
				params: { clusterId: CLUSTER_ID },
				location: { search: { redirect: '/some/path' } },
			})
		).not.toThrow();
	});

	it('stays on the sign-in page of a rolled-back failed build (FAILED with terminatedAt)', () => {
		setConnectedUser(CLUSTER_ID);
		expect(() =>
			redirectAwayFromSignInIfConnected({
				context: { cluster: { status: 'FAILED', terminatedAt: TERMINATED_AT } },
				params: { clusterId: CLUSTER_ID },
			})
		).not.toThrow();
	});

	it('still redirects a connected user away from a FAILED cluster without terminatedAt', () => {
		setConnectedUser(CLUSTER_ID);
		expect(() =>
			redirectAwayFromSignInIfConnected({
				context: { cluster: { status: 'FAILED' } },
				params: { clusterId: CLUSTER_ID },
			})
		).toThrow();
	});

	it('honors an absolute redirect target, with its query', () => {
		setConnectedUser(CLUSTER_ID);
		try {
			redirectAwayFromSignInIfConnected({
				params: { clusterId: CLUSTER_ID },
				location: { search: { redirect: '/some/path?repository=https://github.com/Acme/shop.git' } },
			});
			expect.unreachable('expected a redirect');
		} catch (thrown) {
			// As `href`, which keeps the target's own query; `to` would normalize it as part of the path.
			expect((thrown as { options?: { href?: string } }).options?.href).toBe(
				'/some/path?repository=https://github.com/Acme/shop.git',
			);
		}
	});
});

describe('redirectAwayFromInstanceSignInIfConnected (instance)', () => {
	it('shows the form (no redirect) when there is no connection', () => {
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({ params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID } })
		).not.toThrow();
	});

	it('redirects away when already directly connected', () => {
		setConnectedUser(INSTANCE_ID);
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({ params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID } })
		).toThrow();
	});

	it('shows the form when the INSTANCE is flagged for Fabric Connect, even with a user', () => {
		setConnectedUser(INSTANCE_ID);
		authStore.flagForFabricConnect(INSTANCE_ID, true);
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({ params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID } })
		).not.toThrow();
	});

	it('redirects away for a directly-connected instance even when the parent CLUSTER is fabric-connected', () => {
		setConnectedUser(INSTANCE_ID);
		authStore.flagForFabricConnect(CLUSTER_ID, true); // cluster flag must not suppress the instance redirect
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({ params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID } })
		).toThrow();
	});

	it('stays on the sign-in page of an instance whose cluster was terminated, even when connected', () => {
		setConnectedUser(INSTANCE_ID);
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({
				context: { cluster: { status: 'TERMINATED' } },
				params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID },
			})
		).not.toThrow();
	});

	it('stays on the sign-in page of an instance whose cluster build failed and was rolled back', () => {
		setConnectedUser(INSTANCE_ID);
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({
				context: { cluster: { status: 'FAILED', terminatedAt: TERMINATED_AT } },
				params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID },
			})
		).not.toThrow();
	});

	it('still redirects a connected instance away when its cluster is FAILED without terminatedAt', () => {
		setConnectedUser(INSTANCE_ID);
		expect(() =>
			redirectAwayFromInstanceSignInIfConnected({
				context: { cluster: { status: 'FAILED' } },
				params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID },
			})
		).toThrow();
	});

	it('honors an absolute redirect target, with its query', () => {
		setConnectedUser(INSTANCE_ID);
		try {
			redirectAwayFromInstanceSignInIfConnected({
				params: { clusterId: CLUSTER_ID, instanceId: INSTANCE_ID },
				location: { search: { redirect: '/some/path?repository=https://github.com/Acme/shop.git' } },
			});
			expect.unreachable('expected a redirect');
		} catch (thrown) {
			// As `href`, which keeps the target's own query; `to` would normalize it as part of the path.
			expect((thrown as { options?: { href?: string } }).options?.href).toBe(
				'/some/path?repository=https://github.com/Acme/shop.git',
			);
		}
	});
});

describe('guardInstanceSignIn', () => {
	function open(cluster: object, { signedIn = true } = {}) {
		if (signedIn) {
			setConnectedUser(INSTANCE_ID);
		}
		vi.spyOn(apiClient, 'get').mockResolvedValue({ data: cluster });
		return guardInstanceSignIn({
			context: { cluster: { id: CLUSTER_ID, ...cluster } as Cluster },
			params: { organizationId: 'org-1', clusterId: CLUSTER_ID, instanceId: INSTANCE_ID },
		});
	}

	it('redirects a connected user away from an instance the cluster lists', async () => {
		await expect(open({ status: 'RUNNING', instances: [{ id: INSTANCE_ID, status: 'RUNNING' }] })).rejects
			.toMatchObject({
				options: { to: defaultInstanceRouteUpOne },
			});
	});

	it.each([
		['not listed', []],
		['listed as removed', [{ id: INSTANCE_ID, status: 'TERMINATED' }]],
	])(
		'stays on the page of an instance that is %s, whose own pages send a connected user here',
		async (_, instances) => {
			await expect(open({ status: 'RUNNING', instances })).resolves.toBeUndefined();
		},
	);

	it('goes to the Instances list while the cluster may still be adding the instance', async () => {
		await expect(open({ status: 'UPDATING', instances: [] })).rejects.toMatchObject({
			options: { to: `/org-1/${CLUSTER_ID}/instances` },
		});
	});

	it('leaves a cluster still waiting for setup to the page, which goes there', async () => {
		const waiting = { status: 'PROVISIONING', resetPassword: true, instances: [] };
		await expect(open(waiting, { signedIn: false })).resolves.toBeUndefined();
	});

	it('stays on the page of a cluster its delete still holds, which says the cluster is gone', async () => {
		await expect(open({ status: 'TERMINATING', workflowId: 'wf-1', instances: [] })).resolves.toBeUndefined();
	});
});
