/**
 * @vitest-environment jsdom
 */
import { hobbyistPlanId } from '@/config/constants';
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { Cluster, Organization } from '@/integrations/api/api.patch';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const route = vi.hoisted(() => ({
	params: {} as { organizationId: string; clusterId?: string },
	context: {} as { organization: Organization; cluster?: Cluster },
	search: {} as { upgrade?: string },
	planTypes: undefined as unknown[] | undefined,
}));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => route.params,
	useRouteContext: () => route.context,
	useSearch: () => route.search,
}));
vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: () => true }));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationClusterPermissions: () => ({ create: true, update: true }),
}));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));
vi.mock(
	'@/components/SubNavSimpleLayout',
	() => ({ SubNavSimpleLayout: ({ children }: { children: ReactNode }) => children }),
);
vi.mock('@/features/cluster/components/ClusterPageLayout', () => ({
	ClusterPageLayout: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/ContactUs', () => ({ ContactUs: () => 'contact us' }));
vi.mock('@/components/ErrorComponent', () => ({ ErrorComponent: ({ title }: { title: string }) => <h2>{title}</h2> }));
vi.mock('./ClusterForm', () => ({
	ClusterForm: ({ defaultValues, startOffOnBilling, partialUpgrade, recordLocksOn, planEnded, currentDeployment }: {
		defaultValues: {
			regionPlans: unknown;
			recordLocks?: boolean;
			deploymentDescription: string;
			performanceDescription: string;
		};
		currentDeployment?: { deploymentDescription: string } | null;
		startOffOnBilling: boolean;
		partialUpgrade: unknown;
		recordLocksOn?: boolean;
		planEnded?: boolean;
	}) => (
		<output
			data-plan-ended={String(planEnded)}
			data-deployment={defaultValues.deploymentDescription}
			data-performance={defaultValues.performanceDescription}
			data-current-deployment={String(currentDeployment?.deploymentDescription)}
			data-billing={startOffOnBilling}
			data-partial={JSON.stringify(partialUpgrade ?? null)}
			data-record-locks={String(recordLocksOn)}
			data-default-record-locks={String(defaultValues.recordLocks)}
		>
			{JSON.stringify(defaultValues.regionPlans)}
		</output>
	),
}));
vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));

const colocatedPlan = {
	id: 'plan-colo',
	deploymentType: 'colocated',
	deploymentDescription: 'Shared',
	performanceDescription: 'Shared tier',
} as SchemaPlan;
const dedicatedPlan = {
	id: 'plan-ded',
	deploymentType: 'dedicated',
	deploymentDescription: 'Dedicated',
	performanceDescription: 'Dedicated tier',
	priceUsd: 1500,
} as SchemaPlan;
const hobbyistPlan = { id: hobbyistPlanId, deploymentType: 'colocated', deploymentDescription: 'Shared' } as SchemaPlan;
const usColocated = { id: 'us-1', region: 'US', latencyDescription: 'Low', instanceCount: 2 } as SchemaRegion;
const euDedicated = { id: 'eu-ded', region: 'EU', latencyDescription: 'Low', instanceCount: 2 } as SchemaRegion;

const answer = (key: string, data: unknown) => ({ queryKey: [key], queryFn: async () => data });
vi.mock('@/features/cluster/queries/getPlanTypesQuery', () => ({
	getPlanTypesOptions: () => answer('plans', route.planTypes ?? [colocatedPlan, dedicatedPlan, hobbyistPlan]),
}));
vi.mock('@/features/clusters/queries/getRegionLocationsQuery', () => ({
	getRegionLocationsOptions: ({ availableHosts }: { availableHosts?: boolean }) =>
		answer(`regions-${availableHosts}`, availableHosts ? [usColocated] : [usColocated, euDedicated]),
}));
vi.mock('@/features/clusters/queries/getHarperVersionsQuery', () => ({
	getHarperVersionsOptions: () => answer('versions', { value: [{ name: 'current', version: '5.3.2' }] }),
}));
const live = vi.hoisted(() => ({ cluster: undefined as unknown }));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: () => ({
		queryKey: ['cluster'],
		queryFn: async () => live.cluster ?? new Promise(() => {}),
	}),
}));
vi.mock('@/features/admin/organizationRegions/queries/getOrganizationRegions', () => ({
	getOrganizationRegionsQueryOptions: () => answer('organizationRegions', []),
}));

import { toast } from 'sonner';
import { UpsertCluster } from './index';

const organization = { id: 'org-1', clusters: [] } as unknown as Organization;
const dedicatedCluster = {
	id: 'clu-1',
	name: 'ded',
	status: 'FAILED',
	plans: [{ regionId: 'eu-ded', planId: 'plan-ded' }],
	instances: [],
} as unknown as Cluster;

function renderUpsert() {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<UpsertCluster />
		</QueryClientProvider>,
	);
}

afterEach(() => {
	localStorage.clear();
	route.search = {};
	route.planTypes = undefined;
	live.cluster = undefined;
});

describe('UpsertCluster', () => {
	it('retries a failed dedicated cluster from the dedicated catalog, where its regions are', async () => {
		route.params = { organizationId: 'org-1' };
		route.context = { organization };
		localStorage.setItem(LocalStorageKeys.SavedClusterState, JSON.stringify(dedicatedCluster));
		renderUpsert();

		expect((await screen.findByRole('status')).textContent).toBe('[{"regionId":"eu-ded"}]');
	});

	it('retries a failed dedicated cluster on a retired plan on the deployment its regions resolved against', async () => {
		route.params = { organizationId: 'org-1' };
		route.context = { organization };
		localStorage.setItem(
			LocalStorageKeys.SavedClusterState,
			JSON.stringify({
				...dedicatedCluster,
				deploymentType: 'dedicated',
				plans: [{ regionId: 'eu-ded', planId: 'retired-ded' }],
			}),
		);
		renderUpsert();

		const form = await screen.findByRole('status');
		expect(form.getAttribute('data-deployment')).toBe('Dedicated');
		expect(form.textContent).toBe('[{"regionId":"eu-ded"}]');
	});

	it('leaves defaultValues.recordLocks unset on a fresh create and preserves explicit choices on retry', async () => {
		route.params = { organizationId: 'org-1' };
		route.context = { organization };
		const fresh = renderUpsert();
		expect((await screen.findByRole('status')).getAttribute('data-default-record-locks')).toBe('undefined');
		fresh.unmount();

		localStorage.setItem(
			LocalStorageKeys.SavedClusterState,
			JSON.stringify({ ...dedicatedCluster, recordLocks: false }),
		);
		const retryFalse = renderUpsert();
		expect((await screen.findByRole('status')).getAttribute('data-default-record-locks')).toBe('false');
		retryFalse.unmount();

		localStorage.setItem(
			LocalStorageKeys.SavedClusterState,
			JSON.stringify({ ...dedicatedCluster, recordLocks: true }),
		);
		renderUpsert();
		expect((await screen.findByRole('status')).getAttribute('data-default-record-locks')).toBe('true');
	});

	it('lets a cluster in its grace period resubmit the plan it is on', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		const inGrace = {
			source: 'trial',
			status: 'EXPIRED',
			isActive: false,
			currentStage: 'GRACE',
			endsAt: '2026-08-01T00:00:00.000Z',
			timeline: null,
		};
		route.context = {
			organization,
			cluster: { ...dedicatedCluster, status: 'RUNNING', grant: inGrace } as unknown as Cluster,
		};
		renderUpsert();

		expect((await screen.findByRole('status')).getAttribute('data-plan-ended')).toBe('true');
	});

	it('lets a cluster whose conversion failed resubmit the plan it is on', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		const lapsed = { source: 'purchased', status: 'EXPIRED', isActive: false, currentStage: null, timeline: null };
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				conversionState: 'FAILED',
				grant: lapsed,
			} as unknown as Cluster,
		};
		renderUpsert();

		expect((await screen.findByRole('status')).getAttribute('data-plan-ended')).toBe('true');
	});

	it('opens a self-hosted cluster on a retired plan as self-hosted', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.planTypes = [colocatedPlan, dedicatedPlan, {
			id: 'self-hosted-2',
			deploymentType: 'self-hosted',
			deploymentDescription: 'Self-Hosted',
			performanceDescription: 'Basic',
			priceUsd: 100,
		}];
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				plans: [{ planId: 'self-hosted-retired' }],
				instances: [{ instanceFqdn: 'a.example', operationsApiPort: 9925, status: 'RUNNING' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		const form = await screen.findByRole('status');
		expect(form.getAttribute('data-deployment')).toBe('Self-Hosted');
		expect(form.getAttribute('data-current-deployment')).toBe('Self-Hosted');
	});

	it('still refuses to edit a cluster with a region it cannot resolve', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.context = {
			organization,
			cluster: { ...dedicatedCluster, plans: [{ regionId: 'gone', planId: 'plan-ded' }] } as unknown as Cluster,
		};
		renderUpsert();

		expect(await screen.findByText('Region Unavailable')).toBeTruthy();
	});

	it('refuses to edit a hosted cluster on a retired plan it cannot place in a deployment', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				plans: [{ regionId: 'us-1', planId: 'retired-ded' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		expect(await screen.findByText('Plan Unavailable')).toBeTruthy();
	});

	it('blames the retired plan, not its region, for a dedicated cluster it cannot place in a deployment', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				plans: [{ regionId: 'eu-ded', planId: 'retired-ded' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		expect(await screen.findByText('Plan Unavailable')).toBeTruthy();
	});

	it('refuses to edit a retired plan whose deployment offers no paid tier, rather than open on the trial', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.planTypes = [
			{ ...colocatedPlan, id: 'trial', performanceDescription: 'Trial tier', priceUsd: 0 },
			dedicatedPlan,
		];
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				deploymentType: 'colocated',
				plans: [{ regionId: 'us-1', planId: 'retired-colo' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		expect(await screen.findByText('Plan Unavailable')).toBeTruthy();
	});

	it('opens a version edit of a retired plan with no tier to move to on its deployment label', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1', mode: 'version' } as typeof route.params;
		route.planTypes = [
			{ ...colocatedPlan, id: 'trial', performanceDescription: 'Trial tier', priceUsd: 0 },
			dedicatedPlan,
		];
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				deploymentType: 'colocated',
				plans: [{ regionId: 'us-1', planId: 'retired-colo' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		expect((await screen.findByRole('status')).getAttribute('data-deployment')).toBe('Shared');
	});

	it('opens a retired plan on a paid tier under another label of its type', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		const colocated = (id: string, deploymentDescription: string, priceUsd: number) =>
			({ id, deploymentType: 'colocated', deploymentDescription, performanceDescription: id, priceUsd }) as SchemaPlan;
		route.planTypes = [colocated('Trial tier', 'Trial', 0), colocated('Level 1', 'Colocated', 85), dedicatedPlan];
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				deploymentType: 'colocated',
				plans: [{ regionId: 'us-1', planId: 'retired-colo' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		const form = await screen.findByRole('status');
		expect(form.getAttribute('data-deployment')).toBe('Colocated');
		expect(form.getAttribute('data-performance')).toBe('Level 1');
	});

	it('keeps a dedicated trial on its deployment when it arrives from the Hobbyist upgrade', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.search = { upgrade: 'hobbyist' };
		const trial = { source: 'trial', status: 'ACTIVE', isActive: true, currentStage: null, timeline: null };
		route.context = {
			organization,
			cluster: { ...dedicatedCluster, status: 'RUNNING', grant: trial } as unknown as Cluster,
		};
		renderUpsert();

		expect((await screen.findByRole('status')).getAttribute('data-deployment')).toBe('Dedicated');
	});

	it('opens a dedicated cluster on a retired plan locked on Dedicated, with its regions', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				deploymentType: 'dedicated',
				plans: [{ regionId: 'eu-ded', planId: 'retired-ded' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		const form = await screen.findByRole('status');
		expect(form.getAttribute('data-current-deployment')).toBe('Dedicated');
		expect(form.getAttribute('data-deployment')).toBe('Dedicated');
		expect(form.getAttribute('data-performance')).toBe('Dedicated tier');
		expect(form.textContent).toContain('eu-ded');
	});

	it('opens a retired paid colocated plan on the cheapest paid tier, not the free trial', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		const colocated = (id: string, performanceDescription: string, priceUsd: number) =>
			({
				id,
				deploymentType: 'colocated',
				deploymentDescription: 'Shared',
				performanceDescription,
				priceUsd,
			}) as SchemaPlan;
		route.planTypes = [colocated('trial', 'Trial tier', 0), colocated('level-1', 'Level 1', 85), dedicatedPlan];
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				deploymentType: 'colocated',
				plans: [{ regionId: 'us-1', planId: 'retired-colo' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		expect((await screen.findByRole('status')).getAttribute('data-performance')).toBe('Level 1');
	});

	it('refuses to edit a self-hosted cluster the catalogue offers no plan for', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.context = {
			organization,
			cluster: {
				...dedicatedCluster,
				status: 'RUNNING',
				plans: [{ planId: 'self-hosted-retired' }],
				instances: [{ instanceFqdn: 'a.example', operationsApiPort: 9925, status: 'RUNNING' }],
			} as unknown as Cluster,
		};
		renderUpsert();

		expect(await screen.findByText('Plan Unavailable')).toBeTruthy();
	});

	it('blames an empty catalogue, not the cluster’s plan, when no plan is on offer', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.planTypes = [];
		route.context = { organization, cluster: { ...dedicatedCluster, status: 'RUNNING' } as unknown as Cluster };
		renderUpsert();

		expect(await screen.findByText('Cluster Modification Not Currently Allowed')).toBeTruthy();
	});

	it('opens a cluster from the server when a legacy draft no longer matches the catalog', async () => {
		route.params = { organizationId: 'org-1', clusterId: 'clu-1' };
		route.context = { organization, cluster: { ...dedicatedCluster, status: 'RUNNING' } as unknown as Cluster };
		localStorage.setItem(
			LocalStorageKeys.SavedClusterState,
			JSON.stringify({
				clusterId: 'clu-1',
				clusterName: 'ded',
				skipToBilling: true,
				regionPlans: [{ regionName: 'EU', latencyDescription: 'Lowest' }],
			}),
		);
		renderUpsert();

		const form = await screen.findByRole('status');
		expect(form.textContent).toBe('[{"regionId":"eu-ded"}]');
		expect(form.getAttribute('data-billing')).toBe('false');
		expect(toast.warning).toHaveBeenCalledWith(
			'Your saved cluster changes could not be restored. Please make them again.',
		);
	});

	describe('on the Version page of a cluster with instances on two versions', () => {
		const mixed = {
			...dedicatedCluster,
			status: 'RUNNING',
			plans: [{ regionId: 'eu-ded', planId: 'plan-ded' }],
			instances: [{ status: 'RUNNING', version: '5.3.2' }, { status: 'RUNNING', version: '5.3.0' }],
		};

		it('offers to re-run an upgrade that stopped part way', async () => {
			route.params = { organizationId: 'org-1', clusterId: 'clu-1', mode: 'version' } as typeof route.params;
			route.context = { organization, cluster: mixed as unknown as Cluster };
			renderUpsert();

			const partial = JSON.parse((await screen.findByRole('status')).getAttribute('data-partial')!);
			expect(partial).toMatchObject({ latest: '5.3.2', behindCount: 1 });
		});

		it('reads versions from the live record once the workflow holding it finishes', async () => {
			route.params = { organizationId: 'org-1', clusterId: 'clu-1', mode: 'version' } as typeof route.params;
			route.context = {
				organization,
				cluster: {
					...mixed,
					workflowId: 'wf-1',
					instances: [{ status: 'RUNNING', version: '5.3.0' }, { status: 'RUNNING', version: '5.3.0' }],
				} as unknown as Cluster,
			};
			let release: (cluster: unknown) => void = () => {};
			live.cluster = new Promise((resolve) => (release = resolve));
			renderUpsert();

			await screen.findByRole('status');
			release({ ...mixed, workflowId: null });
			await vi.waitFor(() => {
				const partial = JSON.parse(screen.getByRole('status').getAttribute('data-partial')!);
				expect(partial).toMatchObject({ latest: '5.3.2', behindCount: 1 });
			});
		});

		it('reads record locks from the live record, not the snapshot taken on navigation', async () => {
			route.params = { organizationId: 'org-1', clusterId: 'clu-1', mode: 'version' } as typeof route.params;
			route.context = { organization, cluster: { ...mixed, recordLocks: true } as unknown as Cluster };
			live.cluster = { ...mixed, recordLocks: false };
			renderUpsert();

			await vi.waitFor(() => expect(screen.getByRole('status').getAttribute('data-record-locks')).toBe('false'));
		});

		it('does not while a workflow is still upgrading it', async () => {
			route.params = { organizationId: 'org-1', clusterId: 'clu-1', mode: 'version' } as typeof route.params;
			route.context = { organization, cluster: { ...mixed, workflowId: 'wf-1' } as unknown as Cluster };
			renderUpsert();

			expect((await screen.findByRole('status')).getAttribute('data-partial')).toBe('null');
		});
	});
});
