// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ORGANIZATION_ID = 'org-qmvwv3tdm45a9d4a';
// Each case loads the whole route tree afresh, which takes seconds when the suite runs in parallel.
const LOADS_ROUTE_TREE_MS = 30_000;
const CLUSTER_ID = 'clu-xymqtds2k905g4v7';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

async function withFlag(value: string) {
	vi.stubEnv('VITE_SCHEDULED_SCALING', value);
	vi.resetModules();
	const { rootRouteTree } = await import('@/router/rootRouteTree');
	const { visibleAdminItems } = await import('@/features/admin/components/AdminShell');
	const leafAt = (path: string) => {
		const router = createRouter({
			routeTree: rootRouteTree,
			history: createMemoryHistory({ initialEntries: [path] }),
			context: { queryClient: new QueryClient(), authentication: {} },
		});
		return router.matchRoutes(router.state.location).at(-1)!;
	};
	const staff = { fabricRole: 'fabric_readonly', staffPermissions: ['cluster:read'] } as never;
	return { leafAt, adminLabels: visibleAdminItems(staff).map((item) => item.label) };
}

describe('the scheduled scaling flag', () => {
	it('adds no route and no admin page while it is off', async () => {
		const { leafAt, adminLabels } = await withFlag('');
		expect(leafAt(`/${ORGANIZATION_ID}/${CLUSTER_ID}/scheduled-scaling`).routeId).not.toMatch(/scheduled-scaling$/);
		expect(leafAt('/admin/scheduled-scaling').routeId).not.toMatch(/scheduled-scaling$/);
		expect(adminLabels).not.toContain('Scheduled scaling');
	}, LOADS_ROUTE_TREE_MS);

	it('adds the cluster page beside the other cluster pages, and the staff page, when on', async () => {
		const { leafAt, adminLabels } = await withFlag('true');
		const leaf = leafAt(`/${ORGANIZATION_ID}/${CLUSTER_ID}/scheduled-scaling`);
		expect(leaf.routeId).toMatch(/\$clusterId\/scheduled-scaling$/);
		expect(leaf.params).toMatchObject({ organizationId: ORGANIZATION_ID, clusterId: CLUSTER_ID });
		expect(leafAt('/admin/scheduled-scaling').routeId).toMatch(/\/admin\/scheduled-scaling$/);
		expect(adminLabels).toEqual(['Monitoring', 'Scheduled scaling']);
	}, LOADS_ROUTE_TREE_MS);
});
