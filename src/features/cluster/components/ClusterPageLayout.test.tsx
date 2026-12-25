/** @vitest-environment jsdom */
import type { SubNavItem } from '@/components/SubNavRail';
import type { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const params = { organizationId: 'org-1', clusterId: 'clu-1' };
vi.mock('@tanstack/react-router', () => ({
	useParams: () => params,
	useLocation: () => false,
}));
vi.mock('@/components/SectionRail', () => ({
	SectionRail: ({ items }: { items: SubNavItem[] }) => (
		<ul aria-label="Cluster sections">
			{items.map((item) => <li key={item.to}>{item.label} {item.to}</li>)}
		</ul>
	),
}));
vi.mock('@/features/restart/RestartingNotice', () => ({
	RestartingNotice: ({ onlyWhenHeld }: { onlyWhenHeld?: boolean }) => (
		<p>{onlyWhenHeld ? 'Held requests only' : 'Restarting notice'}</p>
	),
}));
vi.mock(
	'@/features/cluster/components/ClusterWorkflowNotice',
	() => ({
		ClusterWorkflowNotice: ({ clusterId }: { clusterId: string }) => {
			const [first] = useState(clusterId);
			return <p title={first}>Workflow notice</p>;
		},
	}),
);
vi.mock('@/features/cluster/components/ClusterExpiryBanner', () => ({ ClusterExpiryBanner: () => null }));
let permissions = { view: true, update: true };
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationClusterPermissions: () => permissions }));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({ queryKey: [clusterId], staleTime: Infinity }),
}));

import { ClusterPageLayout } from './ClusterPageLayout';

afterEach(() => {
	params.clusterId = 'clu-1';
	cleanup();
	permissions = { view: true, update: true };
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

const TERMINATED_AT = '2026-10-12T00:00:00.000Z';
const selfHostedPlans = [{ planId: 'self-hosted' }] as unknown as Cluster['plans'];

describe(ClusterPageLayout, () => {
	it('offers every section of a running cluster', async () => {
		expect(await railFor({ status: 'RUNNING' })).toEqual([
			'Overview /org-1/clu-1',
			'Usage /org-1/clu-1/usage',
			'Scaling /org-1/clu-1/edit',
			'Version /org-1/clu-1/edit/version',
			'Domains /org-1/clu-1/domains',
			'Record Locks /org-1/clu-1/record-locks',
			'Instances /org-1/clu-1/instances',
		]);
	});

	it.each(['TERMINATED', 'TERMINATING'])('keeps only Overview and Usage for a %s cluster', async (status) => {
		expect(await railFor({ status })).toEqual(['Overview /org-1/clu-1', 'Usage /org-1/clu-1/usage']);
	});

	it('keeps only Overview and Usage for a failed build central manager rolled back', async () => {
		expect(await railFor({ status: 'FAILED', terminatedAt: TERMINATED_AT })).toEqual([
			'Overview /org-1/clu-1',
			'Usage /org-1/clu-1/usage',
		]);
	});

	it('keeps every section of a FAILED cluster without terminatedAt, which may still be serving', async () => {
		expect(await railFor({ status: 'FAILED' })).toHaveLength(7);
	});

	it('starts the workflow notice over for another cluster, as it remembers what it watched', async () => {
		const client = new QueryClient();
		for (const id of ['clu-1', 'clu-2']) {
			client.setQueryData([id], { id, organizationId: 'org-1', instances: [], status: 'RUNNING' });
		}
		const tree = () => (
			<QueryClientProvider client={client}>
				<ClusterPageLayout>page</ClusterPageLayout>
			</QueryClientProvider>
		);
		const view = render(tree());
		expect((await screen.findByText('Workflow notice')).title).toBe('clu-1');
		params.clusterId = 'clu-2';
		view.rerender(tree());
		expect((await screen.findByText('Workflow notice')).title).toBe('clu-2');
	});

	it('leaves a drained restart to the workflow notice but for held requests, and any other restart to both', async () => {
		await railFor({ status: 'RESTARTING', restartStrategy: 'drained', workflowId: 'wf-1' });
		expect(screen.getByText('Held requests only')).toBeTruthy();
		expect(screen.getByText('Workflow notice')).toBeTruthy();
		cleanup();
		await railFor({ status: 'RESTARTING', restartStrategy: 'rolling', workflowId: 'wf-1' });
		expect(screen.getByText('Restarting notice')).toBeTruthy();
	});

	it('keeps only Overview for a removed self-hosted cluster', async () => {
		expect(await railFor({ status: 'REMOVED', plans: selfHostedPlans })).toEqual(['Overview /org-1/clu-1']);
	});

	it('offers a running self-hosted cluster its Configuration and Instances', async () => {
		expect(await railFor({ status: 'RUNNING', plans: selfHostedPlans })).toEqual([
			'Overview /org-1/clu-1',
			'Configuration /org-1/clu-1/edit',
			'Instances /org-1/clu-1/instances',
		]);
	});

	it('still hides the manage sections from a view-only member of a running cluster', async () => {
		permissions = { view: true, update: false };
		expect(await railFor({ status: 'RUNNING' })).toEqual([
			'Overview /org-1/clu-1',
			'Usage /org-1/clu-1/usage',
			'Instances /org-1/clu-1/instances',
		]);
	});
});
