/** @vitest-environment jsdom */
import { seedSignInMarkers, storedSignInMarkers } from '@/features/auth/store/signInMarkersTestHelpers';
import type { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getInstanceUserInfo, onInstanceLogoutSubmit } = vi.hoisted(() => ({
	getInstanceUserInfo: vi.fn(),
	onInstanceLogoutSubmit: vi.fn(),
}));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo }));
vi.mock('@/integrations/api/instance/auth/onInstanceLogoutSubmit', () => ({ onInstanceLogoutSubmit }));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
	Navigate: ({ to }: { to: string }) => <div>redirected to {to}</div>,
	useNavigate: () => vi.fn(),
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
	useRouteContext: () => ({}),
	useRouter: () => ({ invalidate: vi.fn() }),
}));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));
vi.mock('@/features/cluster/components/ClusterPageLayout', () => ({
	ClusterPageLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/features/cluster/components/ClusterUsageCard', () => ({ ClusterUsageCard: () => null }));
vi.mock('@/features/clusters/components/ClusterStateMenu', () => ({ ClusterStateMenu: () => null }));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationClusterPermissions: () => ({ view: true, update: true }),
	useInstanceManagePermission: () => false,
	useContainerOpsPermission: () => false,
	useOrganizationClusterInstancePermissions: () => ({ update: true }),
}));

let cluster: Cluster;
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({
		queryKey: [clusterId],
		queryFn: async () => cluster,
		staleTime: Infinity,
	}),
}));

// Fresh modules, because the store reads the remembered sign-in from storage when it is built.
async function renderOverview(status: string, { resetModules = true } = {}) {
	cluster = {
		id: 'clu-1',
		name: 'prod-east',
		organizationId: 'org-1',
		fqdn: 'prod-east.example.com',
		instances: [{ id: 'ins-1' }],
		status,
	} as Cluster;
	if (resetModules) {
		vi.resetModules();
	}
	const { ClusterHome } = await import('./ClusterHome');
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(['clu-1'], cluster);
	render(
		<QueryClientProvider client={client}>
			<ClusterHome />
		</QueryClientProvider>,
	);
	await act(() => null);
}

beforeEach(() => {
	localStorage.clear();
	seedSignInMarkers({ 'clu-1': 'https://clu-1.example.com:9925/' });
	getInstanceUserInfo.mockResolvedValue({ username: 'admin' });
});

afterEach(() => {
	cleanup();
	vi.resetAllMocks();
});

describe('the overview of a cluster with a remembered sign-in', () => {
	it.each([
		['TERMINATED', 'Cluster Terminated'],
		['TERMINATING', 'Cluster Terminating'],
	])("never checks a %s cluster's sign-in", async (status, heading) => {
		await renderOverview(status);

		expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
		expect(getInstanceUserInfo).not.toHaveBeenCalled();
	});

	it("checks a running cluster's sign-in", async () => {
		await renderOverview('RUNNING');

		expect(await screen.findByText('Enter cluster')).toBeTruthy();
		expect(getInstanceUserInfo).toHaveBeenCalledTimes(1);
	});
});

describe("the overview's sign-out", () => {
	it('posts no logout for a cluster reached through the Fabric Connect proxy, and still disconnects it (#1974)', async () => {
		vi.resetModules();
		const { authStore } = await import('@/features/auth/store/authStore');
		authStore.flagForFabricConnect('clu-1', true);
		await renderOverview('RUNNING', { resetModules: false });

		fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));

		expect(await screen.findByRole('button', { name: 'Direct sign-in' })).toBeTruthy();
		expect(onInstanceLogoutSubmit).not.toHaveBeenCalled();
		expect(authStore.checkForFabricConnect('clu-1')).toBe(false);
		expect(authStore.getConnectionById('clu-1').user).toBeNull();
		expect(storedSignInMarkers()['clu-1']).toBeUndefined();
	});

	it('still logs a direct sign-in out of the cluster', async () => {
		onInstanceLogoutSubmit.mockResolvedValue({ message: 'Logout successful' });
		await renderOverview('RUNNING');

		fireEvent.click(await screen.findByRole('button', { name: 'Direct sign out' }));

		expect(await screen.findByRole('button', { name: 'Direct sign-in' })).toBeTruthy();
		expect(onInstanceLogoutSubmit).toHaveBeenCalledTimes(1);
		expect(onInstanceLogoutSubmit).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'clu-1' }));
		expect(onInstanceLogoutSubmit.mock.calls[0][0].instanceClient.defaults.baseURL)
			.toBe('https://clu-1.example.com:9925/');
	});
});

describe('the self-hosted overview', () => {
	it('signs out of an instance central manager now lists without an address (#2021)', async () => {
		seedSignInMarkers({ 'ins-1': 'https://node-1.example.com:9925/' });
		cluster = {
			id: 'clu-1',
			name: 'on-prem',
			organizationId: 'org-1',
			status: 'RUNNING',
			plans: [{ planId: 'self-hosted-free' }],
			instances: [{ id: 'ins-1', name: 'node-1', status: 'RUNNING' }],
		} as Cluster;
		vi.resetModules();
		const { authStore } = await import('@/features/auth/store/authStore');
		authStore.flagForBasicAuth('ins-1', { username: 'admin', password: 'pw' });
		const { ClusterHome } = await import('./ClusterHome');
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(['clu-1'], cluster);
		render(
			<QueryClientProvider client={client}>
				<ClusterHome />
			</QueryClientProvider>,
		);
		onInstanceLogoutSubmit.mockRejectedValue(new Error('offline'));

		fireEvent.click(await screen.findByRole('button', { name: 'Direct sign out' }));

		expect(await screen.findByRole('button', { name: 'Direct sign-in' })).toBeTruthy();
		expect(onInstanceLogoutSubmit).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'ins-1' }));
		expect(onInstanceLogoutSubmit.mock.calls[0][0].instanceClient.defaults.baseURL)
			.toBe('https://node-1.example.com:9925/');
		expect(authStore.getConnectionById('ins-1').user).toBeNull();
		expect(storedSignInMarkers()['ins-1']).toBeUndefined();
		expect(authStore.checkForBasicAuth('ins-1')).toBeUndefined();
	});

	it('posts no logout for an instance reached through the Fabric Connect proxy, and still signs it out (#1974)', async () => {
		seedSignInMarkers({ 'ins-1': 'https://node-1.example.com:9925/' });
		cluster = {
			id: 'clu-1',
			name: 'on-prem',
			organizationId: 'org-1',
			status: 'RUNNING',
			plans: [{ planId: 'self-hosted-free' }],
			instances: [{ id: 'ins-1', name: 'node-1', status: 'RUNNING', instanceFqdn: 'node-1.example.com' }],
		} as Cluster;
		vi.resetModules();
		const { authStore } = await import('@/features/auth/store/authStore');
		authStore.flagForFabricConnect('ins-1', true);
		const { ClusterHome } = await import('./ClusterHome');
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(['clu-1'], cluster);
		render(
			<QueryClientProvider client={client}>
				<ClusterHome />
			</QueryClientProvider>,
		);

		fireEvent.click(await screen.findByRole('button', { name: 'Direct sign out' }));

		expect(await screen.findByRole('button', { name: 'Direct sign-in' })).toBeTruthy();
		expect(onInstanceLogoutSubmit).not.toHaveBeenCalled();
		expect(authStore.checkForFabricConnect('ins-1')).toBe(false);
		expect(storedSignInMarkers()['ins-1']).toBeUndefined();
	});
});
