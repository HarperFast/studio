/** @vitest-environment jsdom */
import { authStore } from '@/features/auth/store/authStore';
import {
	getPendingPresetSetup,
	rememberPendingPresetSetup,
	resetPendingPresetSetupsForTests,
} from '@/features/clusters/presets/pendingPresetSetup';
import type { LocalUser } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	clusterPresetsEnabled: true,
}));

const navigate = vi.fn();
const hashSearch: { current: Record<string, unknown> } = { current: {} };
vi.mock('@tanstack/react-router', () => {
	const router = { invalidate: vi.fn() };
	return {
		Navigate: ({ to }: { to: string }) => <div>redirected to {to}</div>,
		useNavigate: () => navigate,
		useParams: () => ({ clusterId: 'clu-1' }),
		useRouter: () => router,
		useSearch: () => hashSearch.current,
	};
});
vi.mock('@/components/Breadcrumbs', () => ({ Breadcrumbs: () => null }));
vi.mock('@/hooks/useAuth', () => ({ useCloudAuth: () => ({ user: { email: 'owner@example.com' } }) }));
vi.mock('@/lib/urls/getOperationsUrlForCluster', () => ({
	getOperationsUrlForCluster: () => 'https://clu-1.example.com:9925/',
}));
const cluster = {
	id: 'clu-1',
	organizationId: 'org-1',
	resetPassword: true,
	status: 'RUNNING',
	instances: [{ id: 'ins-1', status: 'RUNNING', tempPassword: 'temp-password' }],
};
vi.mock('./queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({
		queryKey: [clusterId],
		queryFn: async () => cluster,
		staleTime: Infinity,
	}),
	markClusterPasswordSet: vi.fn().mockResolvedValue(undefined),
}));

const newAdmin = { username: 'owner@example.com' } as LocalUser;
const mutate = vi.fn((_params: unknown, { onSuccess }: { onSuccess: (response: unknown) => Promise<void> }) =>
	onSuccess({ message: 'Login successful', user: newAdmin })
);
vi.mock('@/integrations/api/instance/auth/useInstanceResetPasswordMutation', () => ({
	useInstanceResetPasswordMutation: () => ({ isPending: false, mutate }),
}));

const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { success: (...args: unknown[]) => toastSuccess(...args), error: vi.fn() } }));

import { FinishSetup } from './FinishSetup';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	toastSuccess.mockReset();
	mutate.mockClear();
	navigate.mockClear();
	hashSearch.current = {};
	localStorage.clear();
	resetPendingPresetSetupsForTests();
});

async function createAdminUser(fields: { preset?: string; instances?: unknown[] } = {}, username?: string) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(['clu-1'], { ...cluster, ...fields });
	render(
		<QueryClientProvider client={client}>
			<FinishSetup />
		</QueryClientProvider>,
	);
	await waitFor(() => expect(screen.getByLabelText('Confirm Password')).toBeTruthy());
	if (username !== undefined) {
		fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
	}
	fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-strong-password-1' } });
	fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'a-strong-password-1' } });
	fireEvent.click(screen.getByRole('button', { name: 'Create Admin User' }));
}

describe(FinishSetup, () => {
	it('confirms the admin user was created instead of relaying the login response', async () => {
		const setUser = vi.spyOn(authStore, 'setUserForEntity').mockImplementation(() => undefined);
		await createAdminUser();
		await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
		expect(toastSuccess).toHaveBeenCalledWith("Admin user created. You're now signed in to your cluster.");
		expect(setUser).toHaveBeenCalledWith(expect.objectContaining({ id: 'clu-1' }), newAdmin);
	});

	it.each(['HDB_ADMIN', 'hdb_admin', ' Hdb_Admin '])('refuses %j as the admin username', async (username) => {
		await createAdminUser({}, username);
		await waitFor(() => expect(screen.getByText("HDB_ADMIN can't be used. Choose another username.")).toBeTruthy());
		expect(mutate).not.toHaveBeenCalled();
	});

	it('says to connect when setup finished but could not connect again', async () => {
		mutate.mockImplementationOnce((_params, { onSuccess }) => onSuccess({ message: 'Login successful', user: null }));
		const setUser = vi.spyOn(authStore, 'setUserForEntity').mockImplementation(() => undefined);
		await createAdminUser();
		await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
		expect(toastSuccess).toHaveBeenCalledWith('Admin user created. Connect to your cluster to continue.');
		expect(setUser).not.toHaveBeenCalled();
	});

	it('hands setup the sealed capability once every member runs 5.4.0 and holds the cluster key, and nothing otherwise', async () => {
		vi.spyOn(authStore, 'setUserForEntity').mockImplementation(() => undefined);
		await createAdminUser({
			instances: [
				{ id: 'ins-1', status: 'RUNNING', version: '5.4.0', secretsKeyFingerprint: 'fp-1' },
				{ id: 'ins-2', status: 'RUNNING', version: '5.4.1', secretsKeyFingerprint: 'fp-1' },
			],
		});
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(mutate.mock.calls[0][0]).toMatchObject({ sealedSetup: { keyFingerprint: 'fp-1' } });

		cleanup();
		mutate.mockClear();
		await createAdminUser({ instances: [{ id: 'ins-1', status: 'RUNNING', version: '5.3.0' }] });
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(mutate.mock.calls[0][0]).toMatchObject({ sealedSetup: undefined, clusterKeyPending: false });

		for (
			const instances of [[{ id: 'ins-1', status: 'RUNNING', version: '5.4.0' }], [{ id: 'ins-1', status: 'RUNNING' }]]
		) {
			cleanup();
			mutate.mockClear();
			await createAdminUser({ instances });
			await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
			expect(mutate.mock.calls[0][0]).toMatchObject({ sealedSetup: undefined, clusterKeyPending: true });
		}
	});

	it('hands setup the direct URL and every id it must sign out first', async () => {
		vi.spyOn(authStore, 'setUserForEntity').mockImplementation(() => undefined);
		await createAdminUser();
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(mutate).toHaveBeenCalledWith(
			expect.objectContaining({ operationsUrl: 'https://clu-1.example.com:9925/', signInIds: ['clu-1', 'ins-1'] }),
			expect.anything(),
		);
	});

	describe('once the admin user is created', () => {
		const destination = async () => {
			await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
			const { href, to } = navigate.mock.calls[0][0];
			return href ?? to;
		};

		beforeEach(() => {
			vi.spyOn(authStore, 'setUserForEntity').mockImplementation(() => undefined);
		});

		it('goes on to an in-app redirect, keeping its query', async () => {
			hashSearch.current = { redirect: '/org-1/clu-1/usage?tab=storage' };
			await createAdminUser();
			expect(await destination()).toBe('/org-1/clu-1/usage?tab=storage');
			expect(navigate.mock.calls[0][0]).toEqual({ href: '/org-1/clu-1/usage?tab=storage' });
		});

		// The router decodes `?redirect=1` to a number and a repeated key to an array, neither of which is a path.
		it.each([1, ['/a', '/b']])('lands on the home for a redirect of %j', async (redirect) => {
			hashSearch.current = { redirect };
			await createAdminUser();
			expect(await destination()).toBe('/org-1/clu-1');
		});

		it('goes on to set up the preset central-manager records', async () => {
			await createAdminUser({ preset: 'redirects' });
			expect(await destination()).toBe('/org-1/clu-1/setup');
		});

		it('goes on to set up the preset this browser remembers while central-manager records none', async () => {
			rememberPendingPresetSetup('clu-1', 'redirects');
			await createAdminUser();
			expect(await destination()).toBe('/org-1/clu-1/setup');
		});

		it("lands on the home when central-manager records a preset this build doesn't offer, over the one remembered", async () => {
			rememberPendingPresetSetup('clu-1', 'redirects');
			await createAdminUser({ preset: 'retired-preset' });
			expect(await destination()).toBe('/org-1/clu-1');
			await waitFor(() => expect(getPendingPresetSetup('clu-1')).toBeUndefined());
		});

		it('lands on the home when it could not connect, so nobody is signed in to run the setup', async () => {
			mutate.mockImplementationOnce((_params, { onSuccess }) => onSuccess({ message: 'Login successful', user: null }));
			await createAdminUser({ preset: 'redirects' });
			expect(await destination()).toBe('/org-1/clu-1');
		});
	});
});
