// @vitest-environment jsdom
import { auditQueryString } from '@/features/admin/audit/auditAdminApi';
import { AuditSearch } from '@/features/admin/audit/auditSearch';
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
		['/admin/audit', '/audit'],
	])('%s resolves to its own route', (path, expectedId) => {
		expect(matchLeaf(path).routeId).toContain(expectedId);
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

describe('audit search params', () => {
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

	it('keeps the filters a History link carries', () => {
		expect(searchAt('/admin/audit?table=Plan&recordId=pln-1&action=UPDATE&from=2026-12-01')).toEqual({
			table: 'Plan',
			recordId: 'pln-1',
			action: 'UPDATE',
			from: '2026-12-01',
		});
	});

	it('round-trips an id that reads as JSON through a link the router built', () => {
		const router = createRouter({
			routeTree: rootRouteTree,
			history: createMemoryHistory({ initialEntries: ['/admin'] }),
			context: { queryClient: new QueryClient(), authentication: {} },
			parseSearch,
			stringifySearch,
		});
		const href = router.buildLocation({ to: '/admin/audit', search: { recordId: '12345678901234567890' } }).href;
		expect(searchAt(href)).toEqual({ recordId: '12345678901234567890' });
	});

	it('reads a hand-typed id that looks like JSON as the text typed', () => {
		expect(searchAt('/admin/audit?recordId=1e5')).toEqual({ recordId: '1e5' });
		expect(searchAt('/admin/audit?userId=true&table=null')).toEqual({ userId: 'true', table: 'null' });
	});

	it('asks central manager for the id the URL spells, spaces and all', () => {
		const search = searchAt('/admin/audit?recordId=%201e5%20') as AuditSearch;
		expect(auditQueryString(search, 0)).toBe('recordId=%201e5%20&limit(0,101)');
	});
});
