// @vitest-environment jsdom
import { OverallAppSignIn } from '@/features/auth/store/authStore';
import { postSignInRedirect } from '@/lib/urls/postSignInRedirect';
import { rootRouteTree } from '@/router/rootRouteTree';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The links central manager's upgrade emails carry (noticeCopy.js `upgradesUrl`), through the real route tree and guards.
const ORGANIZATION_ID = 'org-qpz5akmyrp1d0opj';
const CLUSTER_ID = 'clu-tc9pqw20vrks2zik';
const LINKS = [
	[`/${ORGANIZATION_ID}/upgrades`, '/_dashboardLayout/_orgsLayout/$organizationId/upgrades', {}],
	[
		`/${ORGANIZATION_ID}/${CLUSTER_ID}/upgrades`,
		'/_dashboardLayout/_orgsLayout/$organizationId/_clusterLayout/$clusterId/upgrades',
		{ clusterId: CLUSTER_ID },
	],
] as const;
const user = { id: 'usr_a', email: 'a@example.com', roles: { [ORGANIZATION_ID]: { role: 'member' } } };

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({
	apiClient: {
		get,
		post: vi.fn(),
		delete: vi.fn(),
		defaults: {},
		interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
	},
}));

function open(path: string, signedIn: boolean) {
	return createRouter({
		routeTree: rootRouteTree,
		history: createMemoryHistory({ initialEntries: [path] }),
		context: {
			queryClient: new QueryClient(),
			authentication: { [OverallAppSignIn]: { isLoading: false, user: signedIn ? user : null } } as never,
		},
	});
}

beforeEach(() => {
	localStorage.clear();
	get.mockImplementation(async (url: string) => {
		if (url === '/User/current') {
			return { data: user };
		}
		if (url === `/Organization/${ORGANIZATION_ID}`) {
			return { data: { id: ORGANIZATION_ID, name: 'Acme', clusters: [{ id: CLUSTER_ID, name: 'Staging' }] } };
		}
		if (url === `/Cluster/${CLUSTER_ID}`) {
			return { data: { id: CLUSTER_ID, name: 'Staging', organizationId: ORGANIZATION_ID } };
		}
		throw Object.assign(new Error(`unexpected GET ${url}`), { response: { status: 404 } });
	});
});

afterEach(() => {
	window.history.replaceState(null, '', '/');
	get.mockReset();
});

describe.each(LINKS)('the upgrade email link %s', (link, routeId, params) => {
	it('goes to sign-in while signed out, carrying the link as the place to continue to', async () => {
		// The dashboard guard reads the page's own hash, as it is when the link is opened.
		window.history.replaceState(null, '', `/#${link}`);
		const router = open(link, false);

		await router.load();

		expect(router.state.location.pathname).toBe('/sign-in');
		expect(router.state.location.search).toEqual({ redirect: link });
		expect(postSignInRedirect(link)).toEqual({ kind: 'app', to: link });
	});

	it('lands on its page once signed in', async () => {
		const router = open(`/sign-in?redirect=${encodeURIComponent(link)}`, true);

		await router.load();

		await vi.waitFor(() => expect(router.state.location.pathname).toBe(link));
		const leaf = router.state.matches.at(-1)!;
		expect(leaf.routeId).toBe(routeId);
		expect(leaf.params).toMatchObject({ organizationId: ORGANIZATION_ID, ...params });
	});
});
