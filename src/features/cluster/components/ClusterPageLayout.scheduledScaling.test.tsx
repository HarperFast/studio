/** @vitest-environment jsdom */
import type { SubNavItem } from '@/components/SubNavRail';
import type { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	scheduledScalingEnabled: true,
}));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
	useLocation: () => false,
}));
vi.mock('@/components/SectionRail', () => ({
	SectionRail: ({ items }: { items: SubNavItem[] }) => (
		<ul aria-label="Cluster sections">
			{items.map((item) => <li key={item.to}>{item.label} {item.to}</li>)}
		</ul>
	),
}));
vi.mock('@/features/restart/RestartingNotice', () => ({ RestartingNotice: () => null }));
vi.mock('@/features/cluster/components/ClusterExpiryBanner', () => ({ ClusterExpiryBanner: () => null }));
const permissions = vi.hoisted(() => ({ view: true, update: true }));
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationClusterPermissions: () => permissions }));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({ queryKey: [clusterId], staleTime: Infinity }),
}));

import { ClusterPageLayout } from './ClusterPageLayout';

afterEach(() => {
	cleanup();
	permissions.view = true;
	permissions.update = true;
});

async function railFor(state: Partial<Cluster>) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(['clu-1'], { id: 'clu-1', organizationId: 'org-1', instances: [], ...state });
	render(
		<QueryClientProvider client={client}>
			<ClusterPageLayout>page</ClusterPageLayout>
		</QueryClientProvider>,
	);
	await act(() => null);
	return screen.getAllByRole('listitem').map((item) => item.textContent);
}

describe('the Scheduled scaling entry', () => {
	it('sits directly under Scaling for a live, managed cluster', async () => {
		expect(await railFor({ status: 'RUNNING' })).toEqual([
			'Overview /org-1/clu-1',
			'Usage /org-1/clu-1/usage',
			'Scaling /org-1/clu-1/edit',
			'Scheduled scaling /org-1/clu-1/scheduled-scaling',
			'Version /org-1/clu-1/edit/version',
			'Domains /org-1/clu-1/domains',
			'Record Locks /org-1/clu-1/record-locks',
			'Instances /org-1/clu-1/instances',
		]);
	});

	it('shows to someone who can only view the cluster', async () => {
		permissions.update = false;
		expect(await railFor({ status: 'RUNNING' })).toContain('Scheduled scaling /org-1/clu-1/scheduled-scaling');
	});

	it('is absent for a terminated or self-hosted cluster', async () => {
		expect(await railFor({ status: 'TERMINATED' })).not.toContain('Scheduled scaling /org-1/clu-1/scheduled-scaling');
		cleanup();
		expect(await railFor({ status: 'RUNNING', plans: [{ planId: 'self-hosted' }] as Cluster['plans'] })).not.toContain(
			'Scheduled scaling /org-1/clu-1/scheduled-scaling',
		);
	});
});
