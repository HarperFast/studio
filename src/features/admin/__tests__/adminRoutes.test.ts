// @vitest-environment jsdom
import { rootRouteTree } from '@/router/rootRouteTree';
import { parseSearch, stringifySearch } from '@/router/searchParams';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';

function routerAt(path: string) {
	return createRouter({
		routeTree: rootRouteTree,
		history: createMemoryHistory({ initialEntries: [path] }),
		// An empty `authentication` leaves dashboardLayout's guard inert, so these tests exercise the
		// admin routes rather than the sign-in redirect.
		context: { queryClient: new QueryClient(), authentication: {} },
	});
}

function matchLeaf(path: string) {
	const router = routerAt(path);
	return router.matchRoutes(router.state.location).at(-1)!;
}

// Regression: adding Regions moved Notifications onto the section index (`path: '/'`), which took
// /admin/notifications — a URL that had already shipped — out of the tree entirely. Every admin
// section needs its own addressable path; /admin is a redirect to the first one.
describe('admin section routes', () => {
	it.each([
		['/admin/notifications', '/notifications'],
		['/admin/regions', '/regions'],
		['/admin/plans', '/plans'],
		['/admin/grants', '/grants'],
		['/admin/promo-codes', '/promo-codes'],
		['/admin/billing', '/billing'],
		['/admin/hosts', '/hosts'],
		['/admin/monitoring', '/monitoring'],
		['/admin/users', '/users'],
		['/admin/users/usr-1', '/users/$userId'],
		['/admin/configuration', '/configuration'],
		['/admin/api-token', '/api-token'],
		['/admin/workflows', '/workflows'],
		['/admin/workflows/wf-1', '/workflows/$workflowId'],
		['/admin/upgrades', '/upgrades'],
		['/admin/upgrades/releases', '/upgrades/releases'],
		['/admin/upgrades/blackouts', '/upgrades/blackouts'],
		['/admin/upgrades/exceptions', '/upgrades/exceptions'],
		['/admin/organizations', '/organizations'],
		['/admin/staff-permissions', '/staff-permissions'],
		['/admin/organizations/org-1', '/organizations/$organizationId'],
	])('%s resolves to its own route', (path, expectedId) => {
		expect(matchLeaf(path).routeId).toContain(expectedId);
	});

	it('remounts an organization page when the organization changes', () => {
		const router = routerAt('/admin');
		const leaf = matchLeaf('/admin/organizations/org-1');
		const remountDeps = router.routesById[leaf.routeId as keyof typeof router.routesById].options.remountDeps;
		expect(remountDeps?.({ params: { organizationId: 'org-2' } } as never)).toEqual({ organizationId: 'org-2' });
	});

	it('/admin no longer claims a section route', () => {
		expect(matchLeaf('/admin').routeId).not.toContain('/notifications');
	});

	it('/admin redirects to the first section', async () => {
		const router = routerAt('/admin');
		await router.load();
		expect(router.state.location.pathname).toBe('/admin/notifications');
	});

	it('round-trips a child workflow id, slashes and all, through its one route parameter', () => {
		const childId = 'wf-1/batch/b1/child';
		const router = routerAt('/admin');
		const href = router.buildLocation({ to: '/admin/workflows/$workflowId', params: { workflowId: childId } }).href;
		expect(href).toBe('/admin/workflows/wf-1%2Fbatch%2Fb1%2Fchild');
		const leaf = matchLeaf(href);
		expect(leaf.routeId).toContain('/workflows/$workflowId');
		expect(leaf.params).toMatchObject({ workflowId: childId });
	});
});

describe('monitoring muteCluster search param', () => {
	const searchAt = (path: string) => {
		const router = createRouter({
			routeTree: rootRouteTree,
			history: createMemoryHistory({ initialEntries: [path] }),
			context: { queryClient: new QueryClient(), authentication: {} },
			parseSearch,
			stringifySearch,
		});
		return router.matchRoutes(router.state.location).at(-1)!.search;
	};
	it.each([
		['clu-o33nmk7e1cylnjr0', 'clu-o33nmk7e1cylnjr0'],
		['%20clu-1%20', 'clu-1'],
		['..', undefined],
		['clu-1%2F..', undefined],
		['', undefined],
		['12345678901234567890', '12345678901234567890'],
	])('?muteCluster=%s → %s', (value, expected) => {
		expect(searchAt(`/admin/monitoring?muteCluster=${value}`)).toEqual({ muteCluster: expected });
	});
});
