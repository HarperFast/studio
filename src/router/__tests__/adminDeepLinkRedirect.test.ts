// @vitest-environment jsdom
import { OverallAppSignIn } from '@/features/auth/store/authStore';
import { rootRouteTree } from '@/router/rootRouteTree';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/config/apiClient', () => ({
	apiClient: { get: vi.fn(() => new Promise(() => {})), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

// An admin URL opened by an account that may not see it is redirected by the route, once, instead of by a
// <Navigate> the shell rendered again on every render of the pending location, which froze the tab.
function open(path: string, user: object) {
	return createRouter({
		routeTree: rootRouteTree,
		history: createMemoryHistory({ initialEntries: [path] }),
		context: {
			queryClient: new QueryClient(),
			authentication: { [OverallAppSignIn]: { isLoading: false, user } } as never,
		},
	});
}

const member = { id: 'usr_a', email: 'a@example.com', roles: {}, fabricRole: 'least_privileged', staffPermissions: [] };

describe('an /admin deep link', () => {
	it.each(['/admin/billing', '/admin/notifications', '/admin'])(
		'sends an account with no staff permissions home from %s',
		async (path) => {
			const router = open(path, member);
			await router.load();
			await vi.waitFor(() => expect(router.state.location.pathname).toBe('/'));
		},
	);

	it("sends staff to their first page when the link names one they don't hold", async () => {
		const router = open('/admin/billing', {
			...member,
			fabricRole: 'fabric_support',
			staffPermissions: ['region:read'],
		});
		await router.load();
		await vi.waitFor(() => expect(router.state.location.pathname).toBe('/admin/regions'));
	});

	it('leaves staff on a page they hold', async () => {
		const router = open('/admin/billing', { ...member, fabricRole: 'fabric_admin', staffPermissions: ['org:read'] });
		await router.load();
		expect(router.state.location.pathname).toBe('/admin/billing');
	});
});
