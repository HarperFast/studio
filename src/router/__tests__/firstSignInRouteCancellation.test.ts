// @vitest-environment jsdom
import { seedSignInMarkers } from '@/features/auth/store/signInMarkersTestHelpers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Transformed here, while the file is collected, which has no timeout, rather than inside the first test's 5s.
import '@/router/rootRouteTree';

const { get, getInstanceUserInfo, registrationInfoBuilt } = vi.hoisted(() => ({
	get: vi.fn(),
	getInstanceUserInfo: vi.fn(),
	registrationInfoBuilt: vi.fn<(entityId: string) => () => Promise<{ version: string }>>(),
}));
vi.mock('@/config/apiClient', () => ({
	apiClient: {
		get,
		post: vi.fn(),
		defaults: { baseURL: 'https://cm.example.com' },
		interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
	},
}));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo }));
vi.mock('@/integrations/api/instance/status/getRegistrationInfo', () => ({
	getRegistrationInfoQueryOptions: ({ entityId }: { entityId: string }) => ({
		queryKey: ['registration_info', entityId],
		queryFn: registrationInfoBuilt(entityId),
		retry: false,
	}),
}));

const ORGANIZATION_ID = 'org-qmvwv3tdm45a9d4a';
const CLUSTER_ID = 'clu-xymqtds2k905g4v7';
const CLUSTER_URL = 'https://cluster.example.com:9925/';
const DEEP_LINK = `/${ORGANIZATION_ID}/${CLUSTER_ID}/logs`;
const cloudUser = { id: 'usr_a', email: 'a@example.com', roles: {} };

let loadedAuthStore: typeof import('@/features/auth/store/authStore').authStore;

/** A page load on a deep link into a remembered cluster, with what `AppRouted` does on every store update. */
async function openDeepLink() {
	vi.resetModules();
	const [{ authStore, OverallAppSignIn }, { queryClient }, { rootRouteTree }, { createMemoryHistory, createRouter }] =
		await Promise.all([
			import('@/features/auth/store/authStore'),
			import('@/react-query/queryClient'),
			import('@/router/rootRouteTree'),
			import('@tanstack/react-router'),
		]);
	const router = createRouter({
		routeTree: rootRouteTree,
		history: createMemoryHistory({ initialEntries: [DEEP_LINK] }),
		context: { queryClient, authentication: { [OverallAppSignIn]: { isLoading: false, user: cloudUser as never } } },
	});
	const erroredMatches: unknown[] = [];
	router.subscribe('onResolved', () => {
		erroredMatches.push(...router.state.matches.filter((match) => match.status === 'error').map(({ error }) => error));
	});
	loadedAuthStore = authStore;
	// Settles the app's own check first, so only the cluster's sign-in can invalidate the router mid-load.
	await new Promise<void>((resolve) => {
		const stop = authStore.listenToAllEntities((connection, id) => {
			if (id === OverallAppSignIn && connection.user) {
				stop?.();
				resolve();
			}
		});
	});
	authStore.listenToAllEntities(() => void router.invalidate());
	void router.load();
	return { authStore, router, erroredMatches };
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	seedSignInMarkers({ OverallAppSignIn: 'OverallAppSignIn', [CLUSTER_ID]: CLUSTER_URL });
	get.mockImplementation(async (url: string) => {
		if (url === '/User/current') {
			return { data: cloudUser };
		}
		if (url === `/Organization/${ORGANIZATION_ID}`) {
			return { data: { id: ORGANIZATION_ID, name: 'Acme' } };
		}
		if (url === `/Cluster/${CLUSTER_ID}`) {
			return { data: { id: CLUSTER_ID, organizationId: ORGANIZATION_ID, name: 'prod', status: 'RUNNING' } };
		}
		throw new Error(`unexpected GET ${url}`);
	});
	// The remembered sign-in's check stays out, so the guard lets the page load before the cluster has a user.
	getInstanceUserInfo.mockReturnValue(new Promise(() => undefined));
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.resetAllMocks();
	vi.restoreAllMocks();
});

describe("a cluster's first sign-in while its page's registration-info read is out (#2213)", () => {
	it('loads the page from a read built after the sign-in, never showing the cancellation as its error', async () => {
		const signedInAtBuild: boolean[] = [];
		registrationInfoBuilt.mockImplementation((entityId) => {
			const signedIn = loadedAuthStore.getSignInRevision(entityId) > 0;
			signedInAtBuild.push(signedIn);
			return () => signedIn ? Promise.resolve({ version: '5.2.0' }) : new Promise(() => undefined);
		});

		const { authStore, router, erroredMatches } = await openDeepLink();
		await vi.waitFor(() => expect(signedInAtBuild).toContain(false));

		authStore.setUserForIdAndKey(CLUSTER_ID, CLUSTER_URL, { username: 'admin' } as never);

		await vi.waitFor(() => expect(router.state.status).toBe('idle'));
		expect(router.state.location.pathname).toBe(DEEP_LINK);
		expect(signedInAtBuild.at(-1)).toBe(true);
		expect(router.state.matches.filter((match) => match.status === 'error')).toEqual([]);
		expect(erroredMatches).toEqual([]);
	});
});
