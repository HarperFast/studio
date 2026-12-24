/** @vitest-environment jsdom */
import { apiClient } from '@/config/apiClient';
import { authStore } from '@/features/auth/store/authStore';
import type { Cluster, User } from '@/integrations/api/api.patch';
import { queryClient } from '@/react-query/queryClient';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let permissions = { update: false } as { update: boolean };
vi.mock('@/hooks/usePermissions', () => ({
	getOrganizationClusterPermissions: () => permissions,
	getOrganizationClusterInstancePermissions: () => permissions,
}));

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }));

const { checkClusterInstanceAuthenticationBeforeLoad } = await import('./instanceLayoutRoute');

const CLUSTER_ID = 'clu-guard';
const PARAMS = { organizationId: 'org-1', clusterId: CLUSTER_ID };
// user is null because the permission helpers are mocked and ignore it; we only need isLoading: false.
const overallAuthReady = { OverallAppSignIn: { isLoading: false, user: null } };

let establishSpy: ReturnType<typeof vi.spyOn>;
let connectionSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	permissions = { update: false };
	vi.spyOn(authStore, 'checkForFabricConnect').mockReturnValue(false);
	vi.spyOn(authStore, 'hasResolvedFabricConnect').mockReturnValue(false);
	// Default: no live connection for the entity (not signed in yet).
	connectionSpy = vi.spyOn(authStore, 'getConnectionById').mockReturnValue({ isLoading: false, user: null });
	establishSpy = vi.spyOn(authStore, 'establishFabricConnectAuth').mockResolvedValue({} as never);
});

afterEach(() => {
	queryClient.clear();
	vi.restoreAllMocks();
	toastError.mockClear();
});

const readOnlyStaffAuth = {
	OverallAppSignIn: {
		isLoading: false,
		user: { fabricRole: 'fabric_readonly', staffPermissions: ['cluster:read', 'cluster:connectReadOnly'] } as User,
	},
};

describe('checkClusterInstanceAuthenticationBeforeLoad', () => {
	it('re-establishes on reload (flag set, not resolved) and returns without redirecting', async () => {
		(authStore.checkForFabricConnect as ReturnType<typeof vi.fn>).mockReturnValue(true);

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: overallAuthReady }, params: PARAMS }),
		).resolves.toBeUndefined();
		expect(establishSpy).toHaveBeenCalledTimes(1);
	});

	it('does not attempt establishment twice in one pass when the reload attempt fails (manage perms)', async () => {
		// Reload: flag set + not resolved -> first attempt runs and fails; even with update permission the
		// permission-gated path must NOT fire a second mint in the same beforeLoad pass.
		(authStore.checkForFabricConnect as ReturnType<typeof vi.fn>).mockReturnValue(true);
		establishSpy.mockRejectedValue(new Error('proxy down'));
		permissions = { update: true };

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: overallAuthReady }, params: PARAMS }),
		).rejects.toMatchObject({ options: { to: expect.stringContaining('/sign-in') } });
		expect(establishSpy).toHaveBeenCalledTimes(1);
	});

	it('does not Fabric Connect over a fresh direct sign-in (reads live auth, not the stale snapshot)', async () => {
		// Simulates a just-completed direct sign-in: the live connection has a user (set synchronously by
		// the sign-in success handler) even though the router-context snapshot would still be empty, and
		// the manager has update permission. The guard must NOT auto-Fabric-Connect over the direct session.
		permissions = { update: true };
		connectionSpy.mockReturnValue({ isLoading: false, user: { username: 'direct-user' } as never });

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: { OverallAppSignIn: { isLoading: false, user: null } } },
				params: PARAMS,
			}),
		).resolves.toBeUndefined();
		expect(establishSpy).not.toHaveBeenCalled();
	});

	it('auto-connects a first-time visitor with manage permission', async () => {
		// Not flagged yet (first visit), but the user can manage -> establish once, no redirect.
		permissions = { update: true };

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: overallAuthReady }, params: PARAMS }),
		).resolves.toBeUndefined();
		expect(establishSpy).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a first visit', false],
		['a reload of a flagged connection', true],
	])('sends a cluster still pending setup to its overview without connecting, on %s', async (_, flagged) => {
		permissions = { update: true };
		(authStore.checkForFabricConnect as ReturnType<typeof vi.fn>).mockReturnValue(flagged);
		const cluster = { id: CLUSTER_ID, organizationId: 'org-1', resetPassword: true } as Cluster;

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: overallAuthReady, cluster },
				params: { ...PARAMS, instanceId: flagged ? 'ins-1' : undefined },
			}),
		).rejects.toMatchObject({ options: { to: `/org-1/${CLUSTER_ID}` } });
		expect(establishSpy).not.toHaveBeenCalled();
	});

	it('connects once setup has finished', async () => {
		permissions = { update: true };
		const cluster = { id: CLUSTER_ID, organizationId: 'org-1', resetPassword: false } as Cluster;

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: overallAuthReady, cluster },
				params: PARAMS,
			}),
		).resolves.toBeUndefined();
		expect(establishSpy).toHaveBeenCalledTimes(1);
	});

	it('connects an instance with an address directly', async () => {
		permissions = { update: true };
		const cluster = {
			id: CLUSTER_ID,
			organizationId: 'org-1',
			instances: [{ id: 'ins-1', status: 'RUNNING', instanceFqdn: 'ins-1.example.com', operationsApiPort: 9925 }],
		} as Cluster;

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: overallAuthReady, cluster },
				params: { ...PARAMS, instanceId: 'ins-1' },
			}),
		).resolves.toBeUndefined();
		expect(establishSpy).toHaveBeenCalledWith({
			id: 'ins-1',
			operationsUrl: 'https://ins-1.example.com:9925/',
			clusterId: CLUSTER_ID,
		});
	});

	describe("for an instance the link's cluster doesn't list", () => {
		const settled = { id: CLUSTER_ID, organizationId: 'org-1', status: 'RUNNING', instances: [] } as unknown as Cluster;
		const run = (cluster: Cluster) => {
			permissions = { update: true };
			vi.spyOn(apiClient, 'get').mockResolvedValue({ data: cluster });
			return checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: overallAuthReady, cluster },
				params: { ...PARAMS, instanceId: 'ins-elsewhere' },
			});
		};

		it.each([
			['a first visit', false, null],
			['a remembered Fabric Connect', true, null],
			['a live sign-in', false, { username: 'admin' }],
		])('connects and resumes nothing, and leaves it to the sign-in page to say so, on %s', async (_, flagged, user) => {
			(authStore.checkForFabricConnect as ReturnType<typeof vi.fn>).mockReturnValue(flagged);
			connectionSpy.mockReturnValue({ isLoading: false, user } as never);
			const checkSpy = vi.spyOn(authStore, 'startSignInCheck').mockImplementation(() => {});

			await expect(run(settled)).rejects.toMatchObject({
				options: { to: `/org-1/${CLUSTER_ID}/instance/ins-elsewhere/sign-in` },
			});
			expect(establishSpy).not.toHaveBeenCalled();
			expect(checkSpy).not.toHaveBeenCalled();
		});

		it('sends it to the Instances list while the cluster may still be adding it', async () => {
			await expect(run({ ...settled, status: 'UPDATING' })).rejects.toMatchObject({
				options: { to: `/org-1/${CLUSTER_ID}/instances` },
			});
			expect(establishSpy).not.toHaveBeenCalled();
		});
	});

	it.each([
		['a first visit', false],
		['a reload of a flagged connection', true],
	])('sends an instance with no address to the Instances list without connecting, on %s', async (_, flagged) => {
		permissions = { update: true };
		(authStore.checkForFabricConnect as ReturnType<typeof vi.fn>).mockReturnValue(flagged);
		const cluster = {
			id: CLUSTER_ID,
			organizationId: 'org-1',
			instances: [{ id: 'ins-1', status: 'RUNNING' }],
		} as Cluster;

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: overallAuthReady, cluster },
				params: { ...PARAMS, instanceId: 'ins-1' },
			}),
		).rejects.toMatchObject({ options: { to: `/org-1/${CLUSTER_ID}/instances` } });
		expect(establishSpy).not.toHaveBeenCalled();
	});

	describe('with a sign-in remembered from before central manager stopped listing the address', () => {
		const addressless = { id: CLUSTER_ID, organizationId: 'org-1', instances: [{ id: 'ins-1', status: 'RUNNING' }] };
		const reachable = {
			...addressless,
			instances: [{ id: 'ins-1', status: 'RUNNING', instanceFqdn: 'ins-1.example.com', operationsApiPort: 9925 }],
		};
		const run = (cluster: object, authentication: object = overallAuthReady) =>
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: authentication as never, cluster: cluster as Cluster },
				params: { ...PARAMS, instanceId: 'ins-1' },
			});

		it.each([
			['signed in', { isLoading: false, user: { username: 'admin' } }],
			['still being checked', { isLoading: true, user: null }],
			['signed in, before the app sign-in is checked', { isLoading: false, user: { username: 'admin' } }, {
				OverallAppSignIn: { isLoading: true, user: null },
			}],
			['signed in, as read-only staff', { isLoading: false, user: { username: 'admin' } }, readOnlyStaffAuth],
		])('sends the instance to the Instances list, %s', async (_, connection, authentication = overallAuthReady) => {
			connectionSpy.mockReturnValue(connection as never);
			const checkSpy = vi.spyOn(authStore, 'startSignInCheck').mockImplementation(() => {});

			await expect(run(addressless, authentication)).rejects.toMatchObject({
				options: { to: `/org-1/${CLUSTER_ID}/instances` },
			});
			expect(checkSpy).not.toHaveBeenCalled();
			expect(establishSpy).not.toHaveBeenCalled();
			expect(toastError).not.toHaveBeenCalled();
		});

		it('still resumes it while it has an address', async () => {
			connectionSpy.mockReturnValue({ isLoading: false, user: { username: 'admin' } } as never);
			const checkSpy = vi.spyOn(authStore, 'startSignInCheck').mockImplementation(() => {});

			await expect(run(reachable)).resolves.toBeUndefined();
			expect(checkSpy).toHaveBeenCalledWith('ins-1');
		});
	});

	it('redirects to sign-in when not flagged and the user cannot manage', async () => {
		permissions = { update: false };

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: overallAuthReady }, params: PARAMS }),
		).rejects.toMatchObject({ options: { to: expect.stringContaining('/sign-in') } });
		expect(establishSpy).not.toHaveBeenCalled();
	});

	it('waits (no redirect) while the app-level sign-in is still loading', async () => {
		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: { OverallAppSignIn: { isLoading: true, user: null } } },
				params: PARAMS,
			}),
		).resolves.toBeUndefined();
		expect(establishSpy).not.toHaveBeenCalled();
	});

	it('does not redirect or crash when the app-level connection is absent from the context', async () => {
		// Regression for the RUM "Cannot read properties of undefined (reading 'user')" TypeError thrown
		// from this beforeLoad: context.authentication has no OverallAppSignIn entry, so overallAuth is
		// undefined. The guard must neither dereference overallAuth.user nor redirect from here — another
		// guard owns that redirect, and stacking redirects in one navigation can corrupt router state.
		// permissions.update is true to prove the manage path is skipped, not taken.
		permissions = { update: true };

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: {} }, params: PARAMS }),
		).resolves.toBeUndefined();
		expect(establishSpy).not.toHaveBeenCalled();
	});

	it('connects a read-only staff caller who cannot manage the cluster', async () => {
		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: readOnlyStaffAuth }, params: PARAMS }),
		).resolves.toBeUndefined();
		expect(establishSpy).toHaveBeenCalledTimes(1);
	});

	it('tells a read-only caller why connecting failed, since they have no sign-in to fall back on', async () => {
		establishSpy.mockRejectedValue(new Error('Read-only Fabric Connect requires Harper 5.3.0 or later'));

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: readOnlyStaffAuth }, params: PARAMS }),
		).rejects.toMatchObject({ options: { to: expect.stringContaining('/sign-in') } });
		expect(toastError).toHaveBeenCalledTimes(1);
	});

	it('keeps a hover preload quiet, and tells the click that follows once', async () => {
		establishSpy.mockRejectedValue(new Error('instance unreachable'));
		const run = (preload: boolean) =>
			checkClusterInstanceAuthenticationBeforeLoad({
				context: { authentication: readOnlyStaffAuth },
				params: PARAMS,
				preload,
			});

		await expect(run(true)).rejects.toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
		await expect(run(false)).rejects.toBeTruthy();
		expect(toastError).toHaveBeenCalledTimes(1);
	});

	it('stays quiet about a failed connect for a manager, who can sign in instead', async () => {
		permissions = { update: true };
		establishSpy.mockRejectedValue(new Error('unreachable'));

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: overallAuthReady }, params: PARAMS }),
		).rejects.toMatchObject({ options: { to: expect.stringContaining('/sign-in') } });
		expect(toastError).not.toHaveBeenCalled();
	});

	it('tells a read-only caller why reconnecting failed after a reload, too', async () => {
		(authStore.checkForFabricConnect as ReturnType<typeof vi.fn>).mockReturnValue(true);
		establishSpy.mockRejectedValue(new Error('instance unreachable'));

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: readOnlyStaffAuth }, params: PARAMS }),
		).rejects.toMatchObject({ options: { to: expect.stringContaining('/sign-in') } });
		expect(establishSpy).toHaveBeenCalledTimes(1);
		expect(toastError).toHaveBeenCalledTimes(1);
	});

	it('says nothing when the caller signed out while connecting', async () => {
		establishSpy.mockRejectedValue(Object.assign(new Error('signed out'), { name: 'SignedOutWhileConnectingError' }));

		await expect(
			checkClusterInstanceAuthenticationBeforeLoad({ context: { authentication: readOnlyStaffAuth }, params: PARAMS }),
		).rejects.toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});
});
