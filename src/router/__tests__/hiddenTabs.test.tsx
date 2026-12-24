// @vitest-environment jsdom
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { rootRouteTree } from '@/router/rootRouteTree';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { answers } = vi.hoisted(() => ({ answers: {} as Record<string, unknown> }));

vi.mock('@/config/getInstanceClient', async (importOriginal) => ({
	...await importOriginal<typeof import('@/config/getInstanceClient')>(),
	getInstanceClient: () => ({
		defaults: { headers: {} },
		// Everything else a page reads stays unanswered, so each page settles on its loading state.
		post: (_url: string, { operation }: { operation: string }) =>
			operation in answers ? Promise.resolve({ data: answers[operation] }) : new Promise(() => undefined),
	}),
}));
vi.mock('@/features/notifications/NotificationsSubscriptionManager', () => ({
	NotificationsSubscriptionManager: () => null,
}));
vi.mock('@/components/NotificationBanner', () => ({ NotificationBanner: () => null }));
vi.mock('@/components/Navbar', () => ({ Navbar: () => null }));
vi.mock('@/features/search/GlobalSearch', () => ({ GlobalSearch: ({ children }: { children: unknown }) => children }));
vi.mock('@/features/instance/applications/components/Chat/FloatingChat', () => ({ FloatingChat: () => null }));
vi.mock('@/lib/monaco/MonacoEditor', () => ({ Editor: () => null, MonacoEditor: () => null }));
vi.mock('@/integrations/datadog/datadog', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/datadog/datadog')>(),
	useOnRouteLoadTracker: () => undefined,
}));

// The lazy pages, loaded here because collecting the file has no timeout.
await Promise.all([
	import('@/features/instance/applications'),
	import('@/features/instance/apis/index.lazy'),
	import('@/features/instance/operations'),
	import('@/features/instance/status'),
]);

const organization = { id: 'org-1', name: 'Acme', clusters: [] };
const cluster = {
	id: 'clu-1',
	organizationId: organization.id,
	name: 'prod',
	status: 'RUNNING',
	fqdn: 'clu-1.example.com',
	instances: [{ id: 'ins-1', status: 'RUNNING', instanceFqdn: 'ins-1.example.com' }],
};
const CLUSTER = `/${organization.id}/${cluster.id}`;
const INSTANCE = `${CLUSTER}/instance/ins-1`;
const TABS = ['databases', 'apis', 'operations', 'status', 'logs', 'config'];
const appUser = { id: 'usr_a', email: 'a@example.com', roles: {} } as never;
const administrator = { username: 'admin', role: { permission: { super_user: true } } } as never;

beforeAll(() => {
	Object.assign(answers, {
		registration_info: { version: '5.4.0' },
		describe_all: {},
		get_studio_configuration: {
			navigation: Object.fromEntries(['applications', ...TABS].map((key) => [key, 'hidden'])),
			pages: [],
		},
	});
	authStore.setUserForIdAndKey(OverallAppSignIn, OverallAppSignIn, appUser);
	for (const id of [cluster.id, 'ins-1']) {
		authStore.setUserForIdAndKey(id, `https://${id}.example.com:9925/`, administrator);
	}
});

afterEach(cleanup);

const Broken = () => <p>no page here</p>;

async function open(path: string) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	queryClient.setQueryData([organization.id], organization);
	queryClient.setQueryData([cluster.id], cluster);
	const router = createRouter({
		routeTree: rootRouteTree,
		history: createMemoryHistory({ initialEntries: [path] }),
		defaultErrorComponent: Broken,
		defaultNotFoundComponent: Broken,
		context: { queryClient, authentication: authStore.getAllConnections() },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	const entityId = path.startsWith(INSTANCE) ? 'ins-1' : cluster.id;
	await waitFor(() => expect(queryClient.getQueryData([entityId, 'get_studio_configuration'])).toBeDefined(), {
		timeout: 4000,
	});
	await waitFor(() => expect(router.state.status).toBe('idle'), { timeout: 4000 });
	return router;
}

describe('a tab the cluster hides, opened by its URL', () => {
	it.each([
		`${CLUSTER}/apps`,
		...TABS.map((tab) => `${CLUSTER}/${tab}`),
		...TABS.map((tab) => `${INSTANCE}/${tab}`),
	])('stays on %s', async (path) => {
		const router = await open(path);
		// Time for the page to render with every tab known to be hidden; a redirect shows in the location as it starts.
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(router.state.location.pathname).toBe(path);
		expect(screen.queryByText('no page here')).toBeNull();
	});

	it("leaves an instance's index, the address that Studio opens on, for /start", async () => {
		const router = await open(INSTANCE);
		await waitFor(() => expect(router.state.location.pathname).toBe(`${INSTANCE}/start`), { timeout: 4000 });
	});
});
