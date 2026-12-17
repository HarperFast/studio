/**
 * @vitest-environment jsdom
 */
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant, Organization } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { act } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get: vi.fn(() => new Promise(() => {})), post } }));
vi.mock('@/features/clusters/hooks/useUpdateCluster', () => ({
	useEditClusterMutation: () => ({ mutate: vi.fn(), isPending: false, reset: vi.fn() }),
}));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useStaffPermission: () => false,
}));

import { ClusterForm } from './ClusterForm';
import { UpsertClusterSchemaType } from './upsertClusterSchema';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	post.mockReset();
});

const clash = 'Cluster name or abbreviated name already exist';
function refusedForClash(): AxiosError {
	return {
		isAxiosError: true,
		message: 'Request failed with status code 409',
		response: { status: 409, data: { type: 'error:ClientError', code: 'ClientError', title: clash, status: 409 } },
	} as AxiosError;
}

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

async function mountCreate(setSavedClusterState: (value: unknown) => void = () => {}) {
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
				setSavedClusterState={setSavedClusterState}
				startOffOnBilling={false}
			/>
		</TestProvider>,
	);
	await act(() => null);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('ClusterForm — a refused create', () => {
	it("keeps central manager's reason beside the submit button, and takes a renamed cluster on the next submit", async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const toastError = vi.spyOn(toast, 'error');
		post.mockRejectedValueOnce(refusedForClash()).mockReturnValueOnce(new Promise(() => {}));
		await mountCreate();
		fireEvent.click(screen.getByRole('button', { name: /Create New Cluster/ }));
		expect(await screen.findByText(clash)).toBeTruthy();
		expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ abbreviatedName: 'test-cluster' }));
		expect(toastError).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText('Cluster Name'), { target: { value: 'Test Cluster Two' } });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Create New Cluster/ })));
		expect(post).toHaveBeenCalledTimes(2);
		expect(post.mock.calls[1][1]).toEqual(expect.objectContaining({ abbreviatedName: 'test-cluster-two' }));
		expect(screen.queryByText(clash)).toBeNull();
	});

	it('frees the form and says so when the create cannot be built', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const toastError = vi.spyOn(toast, 'error');
		const random = vi.spyOn(crypto, 'getRandomValues').mockImplementationOnce(() => {
			throw new Error('no randomness');
		});
		post.mockReturnValue(new Promise(() => {}));
		const setSavedClusterState = vi.fn();
		await mountCreate(setSavedClusterState);
		setSavedClusterState.mockClear();
		fireEvent.change(screen.getByLabelText('Cluster Name'), { target: { value: '東京' } });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Create New Cluster/ })));
		await waitFor(() => expect(toastError).toHaveBeenCalled());
		expect(post).not.toHaveBeenCalled();
		expect(setSavedClusterState).not.toHaveBeenCalled();

		random.mockRestore();
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Create New Cluster/ })));
		await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
		expect(setSavedClusterState).toHaveBeenCalledWith(null);
	});
});
