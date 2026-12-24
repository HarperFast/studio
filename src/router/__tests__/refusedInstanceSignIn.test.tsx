// @vitest-environment jsdom
import { seedSignInMarkers } from '@/features/auth/store/signInMarkersTestHelpers';
import type { QueryClient } from '@tanstack/react-query';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ORGANIZATION_ID = 'org-qmvwv3tdm45a9d4a';
const CLUSTER_ID = 'clu-refused';
const CLUSTER_URL = 'https://refused.example.com:9925/';
const PAGE = `/${ORGANIZATION_ID}/${CLUSTER_ID}/users`;
const TOKEN = 'fabric-connect-token';

const { routers } = vi.hoisted(() => ({
	routers: new Set<{ history: { destroy: () => void }; invalidate: () => Promise<void> }>(),
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@tanstack/react-router-devtools', () => ({ TanStackRouterDevtools: () => null }));
vi.mock('@/features/notifications/NotificationsSubscriptionManager', () => ({
	NotificationsSubscriptionManager: () => null,
}));
vi.mock('@/components/NotificationBanner', () => ({ NotificationBanner: () => null }));
vi.mock('@/components/Navbar', () => ({ Navbar: () => null }));
vi.mock('@/features/search/GlobalSearch', () => ({
	GlobalSearch: ({ children }: { children: unknown }) => children,
	GlobalSearchTrigger: () => null,
}));
vi.mock('@/features/instance/InstanceNavBar', () => ({ InstanceNavBar: () => null }));
vi.mock('@/features/cluster/components/ClusterExpiryStrip', () => ({ ClusterExpiryStrip: () => null }));
vi.mock('@/features/restart/RestartingNotice', () => ({ RestartingNotice: () => null }));
vi.mock('@/features/instance/applications/components/Chat/FloatingChat', () => ({ FloatingChat: () => null }));
vi.mock('@/features/instance/extensions/prototype/PrototypePanel', () => ({ PrototypePanel: () => null }));

/** Registered again after each `resetModules`, which a `vi.mock` factory's result outlives. */
function mockAppModules() {
	vi.doMock('@/integrations/datadog/datadog', async (importOriginal) => ({
		...await importOriginal<typeof import('@/integrations/datadog/datadog')>(),
		useOnRouteLoadTracker: () => undefined,
	}));
	vi.doMock('@/router/useNewRouter', async (importOriginal) => {
		const { useNewRouter } = await importOriginal<typeof import('@/router/useNewRouter')>();
		return {
			useNewRouter: (...args: Parameters<typeof useNewRouter>) => {
				const router = useNewRouter(...args);
				routers.add(router);
				return router;
			},
		};
	});
	// The real layouts and guards down to the instance layout, over one page that reads the instance with the client
	// the instance pages use, and in place of the sign-in form.
	vi.doMock('@/router/rootRouteTree', async () => {
		const { createRoute } = await import('@tanstack/react-router');
		const { useQuery } = await import('@tanstack/react-query');
		const { useInstanceClientIdParams } = await import('@/config/useInstanceClient');
		const { rootRoute } = await import('@/router/rootRoute');
		const { authRouteTree } = await import('@/features/auth/routes');
		const { dashboardLayout } = await import('@/router/dashboardRoute');
		const { orgsLayoutRoute } = await import('@/features/organizations/routes');
		const { orgLayoutRoute } = await import('@/features/organization/routes');
		const { clustersLayoutRoute } = await import('@/features/clusters/routes');
		const { clusterLayoutRoute } = await import('@/features/cluster/clusterLayoutRoute');
		const { createInstanceLayoutRoute } = await import('@/features/instance/instanceLayoutRoute');

		function UsersPage() {
			const { entityId, instanceClient } = useInstanceClientIdParams();
			const { data } = useQuery({
				queryKey: ['list_users', entityId],
				queryFn: async () => (await instanceClient.post('/', { operation: 'list_users' })).data as string,
				retry: false,
			});
			return <p>{data ? `users read as ${data}` : 'no users read'}</p>;
		}
		const instanceLayoutRoute = createInstanceLayoutRoute('cluster');
		const usersRoute = createRoute({ getParentRoute: () => instanceLayoutRoute, path: 'users', component: UsersPage });
		const signInRoute = createRoute({
			getParentRoute: () => clusterLayoutRoute,
			path: 'sign-in',
			component: () => <p>cluster sign-in page</p>,
		});
		return {
			rootRouteTree: rootRoute.addChildren([
				authRouteTree,
				dashboardLayout.addChildren([
					orgsLayoutRoute.addChildren([
						orgLayoutRoute.addChildren([
							clustersLayoutRoute.addChildren([
								clusterLayoutRoute.addChildren([signInRoute, instanceLayoutRoute.addChildren([usersRoute])]),
							]),
						]),
					]),
				]),
			]),
		};
	});
}

mockAppModules();
await import('@/AppRouted');

let cloudUser: object;
let password: string;
let aliceMayList: boolean;
/** What the instance was asked, and what it was presented with. */
let operations: { operation: string; as: string; status: number }[] = [];

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown) {
	const response = { status, statusText: String(status), data, headers: {}, config };
	if (status < 300) {
		return response;
	}
	throw new AxiosError(`Request failed with status code ${status}`, undefined, config, undefined, response);
}

function presented(config: InternalAxiosRequestConfig): string {
	if (config.auth) {
		return `${config.auth.username}:${config.auth.password}`;
	}
	return String(config.headers.get('Authorization') ?? 'cookie');
}

/** Central manager's proxy, for minting, and the instance: Basic Auth against `password`, or the minted token. */
async function operationsApi(config: InternalAxiosRequestConfig) {
	const { operation } = JSON.parse(config.data as string) as { operation: string };
	if (config.baseURL !== CLUSTER_URL) {
		return respond(config, 200, { operation_token: TOKEN });
	}
	const as = presented(config);
	const username = { [`bob:${password}`]: 'bob', 'alice:pw': 'alice', [`Bearer ${TOKEN}`]: 'HDB_ADMIN' }[as];
	const answer = (status: number, data: unknown) => {
		operations.push({ operation, as, status });
		return respond(config, status, data);
	};
	if (!username) {
		return answer(401, { error: 'Login failed' });
	}
	switch (operation) {
		case 'user_info':
			return answer(200, { username });
		case 'registration_info':
			return answer(200, { version: '5.4.1' });
		case 'list_users':
			return username === 'alice' && !aliceMayList
				? answer(403, { error: 'not authorized' })
				: answer(200, username);
	}
	throw new Error(`unexpected operation ${operation}`);
}

/** A page load on the users page of a cluster this browser signed into as bob with Basic Auth. */
async function openUsersPage() {
	vi.resetModules();
	mockAppModules();
	const [{ apiClient }, { authStore }, { queryClient }, { AppRouted }] = await Promise.all([
		import('@/config/apiClient'),
		import('@/features/auth/store/authStore'),
		import('@/react-query/queryClient'),
		import('@/AppRouted'),
	]);
	apiClient.defaults.baseURL = 'https://cm.example.com';
	apiClient.defaults.adapter = async (config) => {
		switch (config.url) {
			case '/User/current':
				return respond(config, 200, cloudUser);
			case `/Organization/${ORGANIZATION_ID}`:
				return respond(config, 200, { id: ORGANIZATION_ID, name: 'Acme' });
			case `/Cluster/${CLUSTER_ID}`:
				return respond(config, 200, {
					id: CLUSTER_ID,
					organizationId: ORGANIZATION_ID,
					name: 'Prod',
					status: 'RUNNING',
					fqdn: 'refused.example.com',
				});
		}
		throw new Error(`unexpected request ${config.url}`);
	};
	authStore.flagForBasicAuth(CLUSTER_ID, { username: 'bob', password, url: CLUSTER_URL });
	render(
		<QueryClientProvider client={queryClient}>
			<AppRouted />
		</QueryClientProvider>,
	);
	await screen.findByText('users read as bob');
	return { authStore, queryClient };
}

async function refetchPage(queryClient: QueryClient) {
	await act(() => queryClient.refetchQueries({ type: 'active', queryKey: ['list_users', CLUSTER_ID] }));
}

const axiosAdapter = axios.defaults.adapter;

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	seedSignInMarkers({ OverallAppSignIn: 'OverallAppSignIn', [CLUSTER_ID]: CLUSTER_URL });
	window.history.replaceState(null, '', `#${PAGE}`);
	cloudUser = { id: 'usr_a', email: 'a@example.com', roles: {} };
	password = 'first';
	aliceMayList = true;
	operations = [];
	// `getInstanceClient` builds its own axios instances, which copy these defaults.
	axios.defaults.adapter = operationsApi;
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	axios.defaults.adapter = axiosAdapter;
	for (const router of routers) {
		router.history.destroy();
	}
	routers.clear();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe('a direct instance sign-in the instance stops accepting (#2117)', () => {
	it('sends the page to the cluster sign-in, and back here after it', async () => {
		const { authStore, queryClient } = await openUsersPage();

		password = 'changed elsewhere';
		await refetchPage(queryClient);

		await screen.findByText('cluster sign-in page');
		expect(window.location.hash).toBe(
			`#/${ORGANIZATION_ID}/${CLUSTER_ID}/sign-in?redirect=${encodeURIComponent(PAGE)}`,
		);
		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toBeUndefined();
	});

	it('reconnects someone who can manage the cluster through Fabric Connect, and the page reads again', async () => {
		cloudUser = {
			id: 'usr_a',
			email: 'a@example.com',
			roles: { [ORGANIZATION_ID]: { permission: { super_user: true } } },
		};
		const { queryClient } = await openUsersPage();

		password = 'changed elsewhere';
		await refetchPage(queryClient);

		await screen.findByText('users read as HDB_ADMIN');
		operations = [];
		await refetchPage(queryClient);
		await waitFor(() => expect(operations).toEqual([{ operation: 'list_users', as: `Bearer ${TOKEN}`, status: 200 }]));
	});

	it('moves on to the user another tab has since signed in as', async () => {
		const { authStore, queryClient } = await openUsersPage();

		password = 'changed elsewhere';
		authStore.flagForBasicAuth(CLUSTER_ID, { username: 'alice', password: 'pw', url: CLUSTER_URL });
		await refetchPage(queryClient);

		await screen.findByText('users read as alice');
	});

	it('shows nothing the old user had read where the new one may not read it', async () => {
		const { authStore, queryClient } = await openUsersPage();

		password = 'changed elsewhere';
		aliceMayList = false;
		authStore.flagForBasicAuth(CLUSTER_ID, { username: 'alice', password: 'pw', url: CLUSTER_URL });
		await refetchPage(queryClient);

		await waitFor(() => expect(operations).toContainEqual({ operation: 'list_users', as: 'alice:pw', status: 403 }));
		expect(await screen.findByText('no users read')).toBeTruthy();
	});

	it('moves on to the Fabric Connect sign-in another tab has since made', async () => {
		cloudUser = {
			id: 'usr_a',
			email: 'a@example.com',
			roles: { [ORGANIZATION_ID]: { permission: { super_user: true } } },
		};
		const { queryClient } = await openUsersPage();

		password = 'changed elsewhere';
		localStorage.removeItem(`Studio:BasicAuth:${CLUSTER_ID}`);
		localStorage.setItem(`Studio:FabricConnect:${CLUSTER_ID}`, 'true');
		await refetchPage(queryClient);

		await screen.findByText('users read as HDB_ADMIN');
	});

	it('leaves nothing mounted on it once a new one takes over without signing out', async () => {
		cloudUser = {
			id: 'usr_a',
			email: 'a@example.com',
			roles: { [ORGANIZATION_ID]: { permission: { super_user: true } } },
		};
		await openUsersPage();

		localStorage.removeItem(`Studio:BasicAuth:${CLUSTER_ID}`);
		localStorage.setItem(`Studio:FabricConnect:${CLUSTER_ID}`, 'true');
		await act(() => [...routers].at(-1)!.invalidate());

		// The page's own client, not only new ones.
		await waitFor(() =>
			expect(operations).toContainEqual({ operation: 'list_users', as: `Bearer ${TOKEN}`, status: 200 })
		);
	});
});
