// @vitest-environment jsdom
import { seedSignInMarkers, storedSignInMarkers } from '@/features/auth/store/signInMarkersTestHelpers';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ORGANIZATION_ID = 'org-qmvwv3tdm45a9d4a';
const CLUSTER_ID = 'clu-xymqtds2k905g4v7';
const INSTANCE_ID = 'ins-xymqtds2k905g4v7-9';
const CLUSTER_PAGE = `/${ORGANIZATION_ID}/${CLUSTER_ID}`;
const INSTANCE_PAGE = `${CLUSTER_PAGE}/instance/${INSTANCE_ID}`;
const SIGN_INS = {
	[CLUSTER_ID]: 'https://cluster.example.com:9925/',
	[INSTANCE_ID]: 'https://ins-9.example.com:9925/',
};
const survivor = { id: 'ins-1', name: 'us-1', status: 'STOPPED', instanceFqdn: 'ins-1.example.com' };
const listed = { id: INSTANCE_ID, name: 'us-9', status: 'RUNNING', instanceFqdn: 'ins-9.example.com' };
const cloudUser = {
	id: 'usr_a',
	email: 'a@example.com',
	roles: { [ORGANIZATION_ID]: { permission: { super_user: true } } },
};

const { getInstanceUserInfo, registrationInfo, createInstanceAuthenticationTokens, routers } = vi.hoisted(() => ({
	getInstanceUserInfo: vi.fn(),
	registrationInfo: vi.fn(),
	createInstanceAuthenticationTokens: vi.fn(),
	routers: new Set<{ history: { destroy: () => void } }>(),
}));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));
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
vi.mock('@/features/cluster/Instances', () => ({ Instances: () => <p>the Instances list</p> }));
vi.mock('@/features/instance/InstanceLayout', () => ({ InstanceLayout: () => <p>the instance's pages</p> }));
vi.mock('@/integrations/api/instance/status/getInstanceHealth', () => ({
	getInstanceHealthQueryOptions: () => ({ queryKey: ['health'], queryFn: () => true }),
}));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo }));
vi.mock('@/integrations/api/instance/auth/createInstanceAuthenticationTokens', async (importOriginal) => ({
	...await importOriginal<object>(),
	createInstanceAuthenticationTokens,
}));
vi.mock('@/integrations/api/instance/status/getRegistrationInfo', () => ({
	getRegistrationInfoQueryOptions: ({ entityId }: { entityId: string }) => ({
		queryKey: ['registration_info', entityId],
		queryFn: registrationInfo,
		retry: false,
	}),
}));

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
}

// Transformed here, while the file is collected, which has no timeout, rather than inside the first test's 5s.
mockAppModules();
await import('@/AppRouted');

function clusterWith(overrides: object) {
	return {
		id: CLUSTER_ID,
		organizationId: ORGANIZATION_ID,
		name: 'prod',
		status: 'RUNNING',
		fqdn: 'cluster.example.com',
		instances: [survivor],
		...overrides,
	};
}

/** Opens `path` as a page load. `cached` is a cluster read a minute ago, which the route takes over a fresh one. */
async function open(path: string, { answer, cached }: { answer: object | Error; cached?: object }) {
	window.history.replaceState(null, '', `#${path}`);
	vi.resetModules();
	mockAppModules();
	const [{ apiClient }, { queryClient }, { authStore }, { AppRouted }] = await Promise.all([
		import('@/config/apiClient'),
		import('@/react-query/queryClient'),
		import('@/features/auth/store/authStore'),
		import('@/AppRouted'),
	]);
	apiClient.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
		const respond = (data: unknown) => ({ status: 200, statusText: '200', data, headers: {}, config });
		switch (config.url) {
			case '/User/current':
				return respond(cloudUser);
			case `/Organization/${ORGANIZATION_ID}`:
				return respond({ id: ORGANIZATION_ID, name: 'Acme', clusters: [] });
			case `/Cluster/${CLUSTER_ID}`:
				if (answer instanceof Error) {
					throw answer;
				}
				return respond(answer);
		}
		throw new Error(`unexpected request ${config.url}`);
	};
	if (cached) {
		queryClient.setQueryData([CLUSTER_ID], cached, { updatedAt: Date.now() - 60_000 });
	}
	render(
		<QueryClientProvider client={queryClient}>
			<AppRouted />
		</QueryClientProvider>,
	);
	return { authStore };
}

function rememberedSignIns() {
	const markers = storedSignInMarkers();
	return Object.keys(SIGN_INS).filter((id) =>
		markers[id] && localStorage.getItem(`Studio:BasicAuth:${id}`) && localStorage.getItem(`Studio:FabricConnect:${id}`)
	);
}

async function settle() {
	await new Promise((resolve) => setTimeout(resolve, 50));
}

function expectNothingSignedInOrOut() {
	expect(rememberedSignIns()).toEqual(Object.keys(SIGN_INS));
	expect(getInstanceUserInfo).not.toHaveBeenCalled();
	expect(createInstanceAuthenticationTokens).not.toHaveBeenCalled();
	expect(registrationInfo).not.toHaveBeenCalled();
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	seedSignInMarkers({ OverallAppSignIn: 'OverallAppSignIn', ...SIGN_INS });
	for (const id of Object.keys(SIGN_INS)) {
		localStorage.setItem(`Studio:BasicAuth:${id}`, btoa(JSON.stringify({ username: 'admin', password: 'hunter2' })));
		localStorage.setItem(`Studio:FabricConnect:${id}`, 'true');
	}
	getInstanceUserInfo.mockResolvedValue({ username: 'admin' });
	registrationInfo.mockResolvedValue({ version: '5.4.0' });
	createInstanceAuthenticationTokens.mockResolvedValue({ operationToken: 'token' });
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	for (const router of routers) {
		router.history.destroy();
	}
	routers.clear();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe('a link to an instance that left its cluster, opened through the whole app (#2165)', () => {
	describe.each([
		['Instance Not Found', "the cluster doesn't list", clusterWith({})],
		[
			'Instance Removed',
			'the cluster lists as terminated',
			clusterWith({ instances: [{ ...listed, status: 'TERMINATED' }] }),
		],
	])('says %s for one %s', (heading, _, answer) => {
		it.each(['sign-in', 'logs', ''])('at /%s, keeping every sign-in and contacting no host', async (page) => {
			await open(`${INSTANCE_PAGE}/${page}`, { answer });

			expect(await screen.findByRole('heading', { name: heading }, { timeout: 4000 })).toBeTruthy();
			await settle();
			expect(window.location.hash).toBe(`#${INSTANCE_PAGE}/sign-in`);
			expect(screen.queryByLabelText('Password')).toBeNull();
			expectNothingSignedInOrOut();
		});
	});

	it('still says so to someone this tab has signed in to that instance directly', async () => {
		localStorage.removeItem(`Studio:FabricConnect:${INSTANCE_ID}`);
		const { authStore } = await open(`${INSTANCE_PAGE}/logs`, { answer: clusterWith({}) });
		authStore.setUserForIdAndKey(INSTANCE_ID, SIGN_INS[INSTANCE_ID], { username: 'admin' } as never);

		expect(await screen.findByRole('heading', { name: 'Instance Not Found' }, { timeout: 4000 })).toBeTruthy();
		await settle();
		expect(window.location.hash).toBe(`#${INSTANCE_PAGE}/sign-in`);
	});
});

describe('a link to an instance the cluster might still list', () => {
	it('opens one added since the cluster was cached', async () => {
		await open(`${INSTANCE_PAGE}/sign-in`, {
			cached: clusterWith({}),
			answer: clusterWith({ instances: [survivor, listed] }),
		});

		expect(await screen.findByRole('heading', { name: 'Sign in to Harper Instance' }, { timeout: 4000 })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Sign In' })).toHaveProperty('disabled', false);
		expect(rememberedSignIns()).toEqual([CLUSTER_ID]);
	});

	it("connects to one added since the cluster was cached, from the instance's own pages", async () => {
		await open(`${INSTANCE_PAGE}/logs`, {
			cached: clusterWith({}),
			answer: clusterWith({ instances: [survivor, listed] }),
		});

		expect(await screen.findByText("the instance's pages", undefined, { timeout: 4000 })).toBeTruthy();
		expect(createInstanceAuthenticationTokens).toHaveBeenCalled();
		expect(window.location.hash).toBe(`#${INSTANCE_PAGE}/logs`);
	});

	it.each(['sign-in', 'logs'])(
		'goes to the Instances list from /%s when the cluster could not be read again',
		async (page) => {
			await open(`${INSTANCE_PAGE}/${page}`, {
				cached: clusterWith({}),
				answer: new AxiosError('Network Error', AxiosError.ERR_NETWORK),
			});

			expect(await screen.findByText('the Instances list', undefined, { timeout: 4000 })).toBeTruthy();
			expect(window.location.hash).toBe(`#${CLUSTER_PAGE}/instances`);
			expectNothingSignedInOrOut();
		},
	);

	it.each(['sign-in', 'logs'])('goes to the Instances list from /%s while the cluster is scaling', async (page) => {
		await open(`${INSTANCE_PAGE}/${page}`, { answer: clusterWith({ status: 'UPDATING' }) });

		expect(await screen.findByText('the Instances list', undefined, { timeout: 4000 })).toBeTruthy();
		expect(window.location.hash).toBe(`#${CLUSTER_PAGE}/instances`);
		expectNothingSignedInOrOut();
	});

	it("shows the route's own error, not the message, when the cluster was never read", async () => {
		await open(`${INSTANCE_PAGE}/sign-in`, { answer: new AxiosError('Network Error', AxiosError.ERR_NETWORK) });

		expect(await screen.findByText("Couldn't Reach the Server", undefined, { timeout: 4000 })).toBeTruthy();
		expect(screen.queryByText(/Instance (Not Found|Removed)/)).toBeNull();
		expectNothingSignedInOrOut();
	});
});
