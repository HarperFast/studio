/**
 * @vitest-environment jsdom
 */
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant, Organization } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClusterForm } from './ClusterForm';
import { UpsertClusterSchemaType } from './upsertClusterSchema';

const createCluster = vi.fn();
vi.mock('@/features/clusters/hooks/useCreateNewCluster', () => ({
	useCreateNewClusterMutation: () => ({ mutate: createCluster, isPending: false, reset: vi.fn() }),
}));
vi.mock('@/features/clusters/hooks/useUpdateCluster', () => ({
	useEditClusterMutation: () => ({ mutate: vi.fn(), isPending: false, reset: vi.fn() }),
}));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useStaffPermission: () => false,
}));

afterEach(() => {
	cleanup();
	createCluster.mockClear();
	vi.restoreAllMocks();
});

const plan = (id: string, priceUsd: number, performance: string): SchemaPlan =>
	({
		id,
		priceUsd,
		planLevel: 0,
		performanceDescription: performance,
		deploymentDescription: 'Colocated',
		deploymentType: 'colocated',
	}) as SchemaPlan;
const HOBBYIST = plan('fabric-block-hobbyist', 20, 'Hobbyist (1K read/min)');
const REGIONS = [({ id: 'us-1', region: 'US', latencyDescription: 'narrow', instanceCount: 2 }) as SchemaRegion];
const COMPED = {
	id: 'cgr-1',
	organizationId: 'org-1',
	source: 'comped',
	status: 'ACTIVE',
	isActive: true,
	shape: [{ planId: HOBBYIST.id, regionId: 'us-1' }],
} as unknown as ClusterGrant;

const defaults = {
	clusterName: 'Test Cluster',
	version: '4.6.0',
	deploymentDescription: 'Colocated',
	performanceDescription: HOBBYIST.performanceDescription!,
	fqdn: '',
	instances: [],
	regionPlans: [{ regionId: 'us-1' }],
	grantId: COMPED.id,
} as UpsertClusterSchemaType;

async function mountCreate() {
	render(
		<TestProvider>
			<ClusterForm
				currentRegions={[]}
				alreadyUsingFree={false}
				defaultValues={defaults}
				deploymentToPerformanceToPlan={{ Colocated: { [HOBBYIST.performanceDescription!]: HOBBYIST } }}
				harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
				mode={undefined}
				organization={{ id: 'org-1', type: 'SELF_SERVICE', unboundGrants: [COMPED] } as unknown as Organization}
				organizationId="org-1"
				organizationRegions={[]}
				canUseCustomRegions={false}
				canDefineCustomRegions={false}
				lockedOrganizationRegionIds={[]}
				partialUpgrade={null}
				planTypes={[HOBBYIST]}
				regionLocationsColocated={REGIONS}
				regionLocationsDedicated={[]}
				setSavedClusterState={() => {}}
				startOffOnBilling={false}
			/>
		</TestProvider>,
	);
	await act(() => null);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function submitCreate() {
	await mountCreate();
	fireEvent.click(screen.getByRole('button', { name: /Create New Cluster/ }));
	await act(() => null);
	expect(createCluster).toHaveBeenCalledTimes(1);
	return createCluster.mock.calls[0][0];
}

async function answer(created: Record<string, unknown>) {
	await act(async () => createCluster.mock.calls[0][1].onSuccess({ id: 'clu-9', ...created }));
}

const successDescription = (success: ReturnType<typeof vi.spyOn>) =>
	(success.mock.calls.at(-1)?.[1] as { description?: string } | undefined)?.description;

describe('ClusterForm — the host name', () => {
	it('offers no host name to type, and says one is assigned on create', async () => {
		await mountCreate();
		expect(screen.getByText('Assigned when the cluster is created.')).toBeTruthy();
		expect(screen.queryByRole('textbox', { name: 'Host Name' })).toBeNull();
		expect(screen.queryByText(/harperfabric\.com/)).toBeNull();
	});

	it('still sends the abbreviated name a central manager without assigned host names needs, from the display name', async () => {
		const body = await submitCreate();
		expect(body.name).toBe('Test Cluster');
		expect(body.abbreviatedName).toBe('test-cluster');
		expect(body.fqdn).toBeUndefined();
	});
});

describe('ClusterForm — after the create', () => {
	it.each([
		['a single generated label', 'brave-otter.harperfabric.com'],
		['the organization-subdomain shape', 'test-cluster.acme.harperfabric.com'],
	])('follows a cluster that is still building, and names its host name in %s', async (_, fqdn) => {
		const success = vi.spyOn(toast, 'success');
		await submitCreate();
		await answer({ fqdn, status: 'PROVISIONING', resetPassword: true, workflowId: 'wf-1' });
		expect(window.location.hash).toBe('#/org-1/clu-9/starting-up');
		expect(successDescription(success)).toBe(`${fqdn} is being provisioned now.`);
	});

	it.each([
		['as claimed', { claimed: true }],
		['by its status', { status: 'RUNNING', resetPassword: true, workflowId: null }],
	])('opens a cluster answered ready for setup %s at its home, which leads on to setup', async (_, readiness) => {
		const success = vi.spyOn(toast, 'success');
		const body = await submitCreate();
		await answer({ ...body, fqdn: 'brave-otter.harperfabric.com', instanceIds: ['ins-1'], ...readiness });
		expect(window.location.hash).toBe('#/org-1/clu-9');
		expect(successDescription(success)).toBe('brave-otter.harperfabric.com has been created.');
	});

	it('follows the build as before when central manager answers in its older shape, without a host name', async () => {
		const success = vi.spyOn(toast, 'success');
		const body = await submitCreate();
		await answer({ ...body, instanceIds: ['ins-1'], workflowId: 'wf-1' });
		expect(window.location.hash).toBe('#/org-1/clu-9/starting-up');
		expect(successDescription(success)).toBe('It is being provisioned now.');
	});
});
