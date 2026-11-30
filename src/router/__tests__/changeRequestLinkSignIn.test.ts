// @vitest-environment jsdom
import { keepSignInRedirect, readSignInRedirect } from '@/features/auth/pendingSignInRedirect';
import { OverallAppSignIn } from '@/features/auth/store/authStore';
import {
	CHANGE_REQUEST_ID,
	createRequestFixture,
	ORGANIZATION_ID,
} from '@/features/changeRequests/changeRequestTestHelpers';
import { postSignInRedirect } from '@/lib/urls/postSignInRedirect';
import { rootRouteTree } from '@/router/rootRouteTree';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The link central-manager hands an agent's user (central-manager#1315), through the real route tree and guards.
const LINK = `/${ORGANIZATION_ID}/change-requests/${CHANGE_REQUEST_ID}`;
const user = { id: 'usr_a', email: 'a@example.com', roles: { [ORGANIZATION_ID]: {} } };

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
			return { data: { id: ORGANIZATION_ID, name: 'Acme' } };
		}
		if (url === `/ClusterChangeRequest/${CHANGE_REQUEST_ID}`) {
			return { data: createRequestFixture() };
		}
		throw Object.assign(new Error(`unexpected GET ${url}`), { response: { status: 404 } });
	});
});

afterEach(() => {
	window.history.replaceState(null, '', '/');
	get.mockReset();
});

describe('a change-request link opened while signed out', () => {
	it('goes to sign-in, carrying the link as the place to continue to', async () => {
		// The dashboard guard reads the page's own hash, as it is when the link is opened.
		window.history.replaceState(null, '', `/#${LINK}`);
		const router = open(LINK, false);

		await router.load();

		expect(router.state.location.pathname).toBe('/sign-in');
		expect(router.state.location.search).toEqual({ redirect: LINK });
		expect(get).not.toHaveBeenCalledWith(`/ClusterChangeRequest/${CHANGE_REQUEST_ID}`);
	});

	it('is a target every sign-in flow follows, inside the app', () => {
		expect(postSignInRedirect(LINK)).toEqual({ kind: 'app', to: LINK });
	});

	it('is kept across an emailed verify or reset link', () => {
		const flow = keepSignInRedirect(LINK);

		expect(readSignInRedirect(flow)?.redirect).toBe(LINK);
	});
});

describe('signing in with a change-request link to continue to', () => {
	it.each(['/sign-in', '/sign-up'])('lands on the change request from %s once signed in', async (page) => {
		const router = open(`${page}?redirect=${encodeURIComponent(LINK)}`, true);

		await router.load();

		await vi.waitFor(() => expect(router.state.location.pathname).toBe(LINK));
		const leaf = router.state.matches.at(-1)!;
		expect(leaf.routeId).toBe('/_dashboardLayout/_orgsLayout/$organizationId/change-requests/$changeRequestId');
		expect(leaf.params).toMatchObject({ organizationId: ORGANIZATION_ID, changeRequestId: CHANGE_REQUEST_ID });
	});
});
