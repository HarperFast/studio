/** @vitest-environment jsdom */
import { authStore } from '@/features/auth/store/authStore';
import { storedSignInMarkers } from '@/features/auth/store/signInMarkersTestHelpers';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { describeCluster } from '@/features/clusters/lib/clusterListModel';
import type { Cluster, Instance, LocalUser } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import axios, { type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterCard } from './ClusterCard';

const { getClusterInfo, clusterClient } = vi.hoisted(() => ({
	getClusterInfo: vi.fn(),
	clusterClient: { post: vi.fn() },
}));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', async importOriginal => ({
	...await importOriginal<typeof import('@/features/cluster/queries/getClusterInfoQuery')>(),
	getClusterInfo,
}));
vi.mock('@/config/useInstanceClient', () => ({ useInstanceClient: () => clusterClient }));
vi.mock('@tanstack/react-router', () => {
	const router = { navigate: vi.fn(), invalidate: vi.fn() };
	return {
		useParams: () => ({}),
		useRouter: () => router,
		Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => <a href={to} {...props}>{children}</a>,
	};
});
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationClusterPermissions: () => ({ view: true, create: true, update: true, remove: true }),
	useContainerOpsPermission: () => false,
}));
vi.mock('@/hooks/useLocalStorage', () => ({ useLocalStorage: () => [null, vi.fn()] }));
vi.mock(
	'@/hooks/useClusterContainerOps',
	() => ({ useClusterContainerOps: () => ({ run: vi.fn(), isPending: false }) }),
);
vi.mock(
	'@/features/clusters/mutations/terminateCluster',
	async importOriginal => ({
		...await importOriginal<typeof import('@/features/clusters/mutations/terminateCluster')>(),
		useTerminateClusterMutation: () => ({ mutate: vi.fn(), isPending: false }),
	}),
);
vi.mock('@/features/clusters/components/ClusterProgress', () => ({ ClusterProgress: () => null }));

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});

const user = { username: 'admin' } as LocalUser;
const cluster = {
	id: 'clu-a',
	name: 'Production',
	organizationId: 'org-a',
	status: 'RUNNING',
	fqdn: 'api.example.test',
	plans: [{ planId: 'shared', region: 'US East' }],
} as Cluster;
const instance = (id: string, instanceFqdn?: string) =>
	({ id, clusterId: 'clu-a', instanceFqdn, operationsApiPort: 9925, operationsApiSecure: true }) as Instance;
const credential = { username: 'admin', password: 'pw' };

// Members' logouts are built by authStore from `getInstanceClient`, so they reach axios's default adapter.
const defaultAdapter = axios.defaults.adapter;
const memberLogout = vi.fn<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>();
const loggedOut = (config: InternalAxiosRequestConfig): AxiosResponse => ({
	status: 200,
	statusText: 'OK',
	data: { message: 'Logout successful' },
	headers: {},
	config,
});

function memberLogouts() {
	return memberLogout.mock.calls.map(([config]) => ({
		url: config.baseURL,
		body: JSON.parse(config.data as string) as unknown,
		auth: config.auth,
		withCredentials: config.withCredentials,
	}));
}

let queryClient: QueryClient;

beforeEach(() => {
	queryClient = new QueryClient();
	memberLogout.mockImplementation(async (config) => loggedOut(config));
	axios.defaults.adapter = memberLogout as AxiosAdapter;
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	queryClient.clear();
	axios.defaults.adapter = defaultAdapter;
	for (const id of ['clu-a', 'ins-a', 'ins-b']) {
		authStore.signOutLocally(id);
	}
	localStorage.clear();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

function signedOut(id: string) {
	return {
		user: authStore.getConnectionById(id).user,
		marker: storedSignInMarkers()[id],
		fabricConnect: authStore.checkForFabricConnect(id),
		basicAuth: authStore.checkForBasicAuth(id),
	};
}

const cleared = { user: null, marker: undefined, fabricConnect: false, basicAuth: undefined };

const nodeA = {
	url: 'https://node-a.example.test:9925/',
	body: { operation: 'logout' },
	auth: undefined,
	withCredentials: true,
};
const nodeB = {
	url: 'https://node-b.example.test:9925/',
	body: { operation: 'logout' },
	auth: credential,
	withCredentials: false,
};

function signInToClusterAndInstances() {
	authStore.flagForBasicAuth('clu-a', { ...credential, url: 'https://api.example.test:9925/' });
	authStore.setUserForEntity(cluster, user);
	authStore.flagForFabricConnect('ins-a', true);
	authStore.setUserForEntity(instance('ins-a', 'node-a.example.test'), user);
	authStore.flagForBasicAuth('ins-b', { ...credential, url: nodeB.url });
	authStore.setUserForEntity(instance('ins-b', 'node-b.example.test'), user);
}

function signInToClusterAndMembersDirectly() {
	authStore.flagForBasicAuth('clu-a', { ...credential, url: 'https://api.example.test:9925/' });
	authStore.setUserForEntity(cluster, user);
	authStore.setUserForEntity(instance('ins-a', 'node-a.example.test'), user);
	authStore.flagForBasicAuth('ins-b', { ...credential, url: nodeB.url });
	authStore.setUserForEntity(instance('ins-b', 'node-b.example.test'), user);
}

const openMenu = () =>
	fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });

async function signOutOfCluster() {
	render(
		<QueryClientProvider client={queryClient}>
			<ClusterCard item={describeCluster(cluster)} />
		</QueryClientProvider>,
	);
	openMenu();
	// In act, or the card's own updates after the click print act() warnings through console.error.
	await act(async () => {
		fireEvent.click(screen.getByRole('menuitem', { name: 'Direct Sign Out' }));
		await vi.waitFor(() => expect(authStore.getConnectionById('clu-a').user).toBeNull());
	});
}

describe('ClusterCard Direct Sign Out', () => {
	it('signs out an instance central manager now lists without an address (#2021)', async () => {
		signInToClusterAndInstances();
		expect(storedSignInMarkers()).toEqual({
			'clu-a': 'https://api.example.test:9925/',
			'ins-a': 'https://node-a.example.test:9925/',
			'ins-b': 'https://node-b.example.test:9925/',
		});
		getClusterInfo.mockResolvedValue({
			...cluster,
			instances: [instance('ins-a'), instance('ins-b', 'node-b.example.test')],
		});
		clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } });

		await signOutOfCluster();

		expect(signedOut('ins-a')).toEqual(cleared);
		expect(signedOut('ins-b')).toEqual(cleared);
		expect(signedOut('clu-a')).toEqual(cleared);
		expect(clusterClient.post).toHaveBeenCalledExactlyOnceWith('/', { operation: 'logout' });
		expect(getClusterInfo).toHaveBeenCalledWith('clu-a');
		await vi.waitFor(() => expect(memberLogouts()).toEqual([nodeB]));
	});

	it('sends each member a logout at the URL it signed into, address or not, and the cluster only its own (#2185)', async () => {
		signInToClusterAndMembersDirectly();
		getClusterInfo.mockResolvedValue({
			...cluster,
			instances: [instance('ins-a'), instance('ins-b', 'node-b.example.test')],
		});
		clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } });

		await signOutOfCluster();

		await vi.waitFor(() => expect(memberLogouts()).toEqual([nodeA, nodeB]));
		expect(clusterClient.post).toHaveBeenCalledExactlyOnceWith('/', { operation: 'logout' });
		for (const id of ['clu-a', 'ins-a', 'ins-b']) {
			expect(signedOut(id), id).toEqual(cleared);
		}
	});

	it('signs everyone out, and gives the menu back, while one member logout hangs and another fails', async () => {
		signInToClusterAndMembersDirectly();
		getClusterInfo.mockResolvedValue({
			...cluster,
			instances: [instance('ins-a', 'node-a.example.test'), instance('ins-b', 'node-b.example.test')],
		});
		clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } });
		let answerNodeA: () => void = () => undefined;
		memberLogout.mockImplementation((config) =>
			config.baseURL === nodeA.url
				? new Promise((resolve) => (answerNodeA = () => resolve(loggedOut(config))))
				: Promise.reject(new Error('Network Error'))
		);

		await signOutOfCluster();
		openMenu();

		await vi.waitFor(() =>
			expect(screen.getByRole('menuitem', { name: 'Direct Sign In' }).getAttribute('aria-disabled')).toBeNull()
		);
		expect(memberLogouts()).toEqual([nodeA, nodeB]);
		for (const id of ['clu-a', 'ins-a', 'ins-b']) {
			expect(signedOut(id), id).toEqual(cleared);
		}
		answerNodeA();
	});

	it('signs out locally when the cluster logout fails', async () => {
		signInToClusterAndInstances();
		getClusterInfo.mockResolvedValue({
			...cluster,
			instances: [instance('ins-a', 'node-a.example.test'), instance('ins-b', 'node-b.example.test')],
		});
		clusterClient.post.mockRejectedValue(new Error('Network Error'));

		await signOutOfCluster();

		for (const id of ['clu-a', 'ins-a', 'ins-b']) {
			expect(signedOut(id), id).toEqual(cleared);
		}
	});

	it.each([
		['succeeds', () => clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } })],
		['fails', () => clusterClient.post.mockRejectedValue(new Error('Network Error'))],
	])('gives the menu back once signed out, when the cluster logout %s', async (_, answer) => {
		authStore.setUserForEntity(cluster, user);
		getClusterInfo.mockResolvedValue({ ...cluster, instances: [] });
		answer();

		await signOutOfCluster();
		openMenu();

		await vi.waitFor(() =>
			expect(screen.getByRole('menuitem', { name: 'Direct Sign In' }).getAttribute('aria-disabled')).toBeNull()
		);
		expect(screen.getByRole('menuitem', { name: 'Instances' }).getAttribute('aria-disabled')).toBeNull();
	});

	it('signs out the instances cached for the cluster when its lookup fails, without filing that in RUM (#2179)', async () => {
		signInToClusterAndMembersDirectly();
		queryClient.setQueryData(getClusterInfoQueryOptions('clu-a').queryKey, {
			...cluster,
			instances: [instance('ins-a'), instance('ins-b', 'node-b.example.test')],
		});
		const lookupFailure = new Error('Request failed with status code 503');
		getClusterInfo.mockRejectedValue(lookupFailure);
		clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } });
		const consoleError = vi.spyOn(console, 'error');

		await signOutOfCluster();

		await vi.waitFor(() => expect(memberLogouts()).toEqual([nodeA, nodeB]));
		for (const id of ['clu-a', 'ins-a', 'ins-b']) {
			expect(signedOut(id), id).toEqual(cleared);
		}
		expect(clusterClient.post).toHaveBeenCalledExactlyOnceWith('/', { operation: 'logout' });
		// The RUM SDK files every console.error as an error; debug isn't collected, and gets the message only.
		expect(consoleError).not.toHaveBeenCalled();
		expect(console.debug).toHaveBeenCalledWith(expect.any(String), lookupFailure.message);
	});

	it('reads the cluster before trusting the instances cached for it', async () => {
		signInToClusterAndMembersDirectly();
		queryClient.setQueryData(getClusterInfoQueryOptions('clu-a').queryKey, {
			...cluster,
			instances: [instance('ins-a')],
		});
		getClusterInfo.mockResolvedValue({
			...cluster,
			instances: [instance('ins-a'), instance('ins-b', 'node-b.example.test')],
		});
		clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } });

		await signOutOfCluster();

		await vi.waitFor(() => expect(memberLogouts()).toEqual([nodeA, nodeB]));
		expect(signedOut('ins-b')).toEqual(cleared);
	});

	it('signs out only the cluster when its instances cannot be read and none are cached', async () => {
		authStore.setUserForEntity(cluster, user);
		authStore.setUserForEntity(instance('ins-b', 'node-b.example.test'), user);
		getClusterInfo.mockRejectedValue(new Error('offline'));
		clusterClient.post.mockResolvedValue({ data: { message: 'Logout successful' } });
		const consoleError = vi.spyOn(console, 'error');

		await signOutOfCluster();

		expect(storedSignInMarkers()).toEqual({ 'ins-b': 'https://node-b.example.test:9925/' });
		expect(memberLogout).not.toHaveBeenCalled();
		expect(consoleError).not.toHaveBeenCalled();
	});
});
