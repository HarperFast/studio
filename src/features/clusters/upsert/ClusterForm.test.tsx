/**
 * @vitest-environment jsdom
 */
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, put, post: vi.fn() } }));

vi.mock('@tanstack/react-router', () => {
	const router = { invalidate: vi.fn() };
	const navigate = vi.fn();
	return { useNavigate: () => navigate, useRouter: () => router };
});

vi.mock('sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(() => 'saving'), dismiss: vi.fn() },
}));

import type { HarperVersionsResponse } from '@/features/clusters/queries/getHarperVersionsQuery';
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant, Organization } from '@/integrations/api/api.patch';
import { ENTERPRISE } from '@/integrations/api/orgType';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { ClusterBilling } from './ClusterBilling';
import { ClusterForm } from './ClusterForm';

/** Central manager's `assertClusterMutable` refusal, through Harper's REST problem-details serializer. */
const refusal = 'Cluster has an instance that is not RUNNING (ins-1: FAILED). Resolve the instance before the update.';
function refused(): AxiosError {
	return {
		isAxiosError: true,
		message: 'Request failed with status code 400',
		response: { status: 400, data: { type: 'error:ClientError', code: 'ClientError', title: refusal, status: 400 } },
	} as AxiosError;
}

function newQueryClient() {
	return new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
}

const plan = {
	id: 'plan-1',
	deploymentDescription: 'Shared',
	performanceDescription: 'Basic',
	priceUsd: 0,
} as SchemaPlan;

const partial = { latest: '5.0.2', behindCount: 1, total: 2, ambiguous: false };
function versionForm(
	version = '5.0.2',
	queryClient = newQueryClient(),
	partialUpgrade: typeof partial | null = partial,
	maxBatchSize?: number,
	harperVersions?: HarperVersionsResponse,
) {
	return (
		<QueryClientProvider client={queryClient}>
			<ClusterForm
				alreadyUsingFree={false}
				clusterId="clu-1"
				currentRegions={[]}
				defaultValues={{
					clusterName: 'my-cluster',
					abbreviatedName: '',
					version,
					deploymentDescription: 'Shared',
					performanceDescription: 'Basic',
					regionPlans: [],
					instances: [],
				}}
				deploymentToPerformanceToPlan={{ Shared: { Basic: plan } }}
				harperVersions={harperVersions}
				mode="version"
				organization={{ id: 'org-1' } as Organization}
				organizationId="org-1"
				organizationRegions={[]}
				canUseCustomRegions={false}
				canDefineCustomRegions={false}
				lockedOrganizationRegionIds={[]}
				partialUpgrade={partialUpgrade}
				maxBatchSize={maxBatchSize}
				planTypes={[plan]}
				regionLocationsColocated={[]}
				regionLocationsDedicated={[]}
				setSavedClusterState={vi.fn()}
				startOffOnBilling={false}
			/>
		</QueryClientProvider>
	);
}
const renderVersionForm = () => render(versionForm());

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	consoleError.mockRestore();
	vi.resetAllMocks();
});

describe('ClusterForm — a refused edit', () => {
	it("keeps central manager's reason beside the submit button, instead of a toast that fades", async () => {
		put.mockRejectedValue(refused());
		const { findByRole, findByText } = renderVersionForm();
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(submit);

		expect((await findByText(refusal)).getAttribute('role')).toBe('alert');
		expect(put).toHaveBeenCalledWith('/Cluster/clu-1', expect.objectContaining({ version: '5.0.2' }), {
			timeout: 0,
		});
		expect(toast.error).not.toHaveBeenCalled();
		expect(toast.dismiss).toHaveBeenCalledWith('saving');
		expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ response: expect.anything() }));
	});

	it('drops the reason when the edit is submitted again', async () => {
		put.mockRejectedValueOnce(refused()).mockReturnValue(new Promise(() => {}));
		const { findByRole, findByText, queryByText } = renderVersionForm();
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		fireEvent.click(submit);
		await findByText(refusal);

		await waitFor(() => expect(submit.disabled).toBe(false));
		fireEvent.click(submit);

		await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
		expect(queryByText(refusal)).toBeNull();
	});
});

describe('ClusterForm — the version picker', () => {
	it('follows the version the cluster runs when it moves under an untouched form', async () => {
		put.mockReturnValue(new Promise(() => {}));
		const queryClient = newQueryClient();
		const { findByRole, rerender } = render(versionForm('5.0.2', queryClient));
		await findByRole('button', { name: /Edit Cluster/ });

		rerender(versionForm('5.0.3', queryClient));
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		fireEvent.click(submit);

		await waitFor(() =>
			expect(put).toHaveBeenCalledWith('/Cluster/clu-1', expect.objectContaining({ version: '5.0.3' }), {
				timeout: 0,
			})
		);
	});

	it('keeps another field the user changed when the version moves', async () => {
		const queryClient = newQueryClient();
		const { findByRole, getByLabelText, rerender } = render(versionForm('5.0.2', queryClient, null));
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		fireEvent.click(getByLabelText('Immediate upgrade and restart'));
		await waitFor(() => expect(submit.disabled).toBe(false));

		rerender(versionForm('5.0.3', queryClient, null));
		await act(async () => {});

		expect((getByLabelText('Immediate upgrade and restart') as HTMLInputElement).checked).toBe(true);
		expect(submit.disabled).toBe(false);
	});
});

describe('ClusterForm — the version picker, through an ambiguous target', () => {
	it('clears for an unknown target, then follows the next known one', async () => {
		put.mockReturnValue(new Promise(() => {}));
		const queryClient = newQueryClient();
		const { findByRole, rerender } = render(versionForm('5.0.2', queryClient));
		await findByRole('button', { name: /Edit Cluster/ });

		rerender(versionForm(undefined as unknown as string, queryClient));
		rerender(versionForm('5.0.3', queryClient));
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		fireEvent.click(submit);

		await waitFor(() =>
			expect(put).toHaveBeenCalledWith('/Cluster/clu-1', expect.objectContaining({ version: '5.0.3' }), {
				timeout: 0,
			})
		);
	});
});

describe('ClusterForm — payment review', () => {
	it('sends a draft that is no longer valid back to the details instead of submitting it', async () => {
		const queryClient = newQueryClient();
		queryClient.setQueryData(['org-1'], { id: 'org-1', type: ENTERPRISE } as Organization);
		const { findByRole, findByText, queryByText } = render(
			<QueryClientProvider client={queryClient}>
				<ClusterForm
					alreadyUsingFree={false}
					clusterId="clu-1"
					currentRegions={[{ key: 'oreg-1', name: 'EU edge' }]}
					defaultValues={{
						clusterName: 'my-cluster',
						abbreviatedName: '',
						version: '5.0.2',
						deploymentDescription: 'Shared',
						performanceDescription: 'Basic',
						// The region shrank to one datacenter while the user was on the payment page.
						regionPlans: [{ regionId: 'oreg-1', quantity: 1 }],
						instances: [],
					}}
					deploymentToPerformanceToPlan={{ Shared: { Basic: plan } }}
					harperVersions={undefined}
					mode={undefined}
					organization={{ id: 'org-1', type: ENTERPRISE } as Organization}
					organizationId="org-1"
					organizationRegions={[{
						id: 'oreg-1',
						organizationId: 'org-1',
						name: 'EU edge',
						placement: { gcp: ['europe-west1-b'] },
						fallbackGroup: null,
						active: true,
					}]}
					canUseCustomRegions={true}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={['oreg-1']}
					partialUpgrade={null}
					planTypes={[plan]}
					regionLocationsColocated={[]}
					regionLocationsDedicated={[]}
					setSavedClusterState={vi.fn()}
					startOffOnBilling={true}
				/>
			</QueryClientProvider>,
		);
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(submit);

		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('Some cluster details are no longer valid. Please review them.')
		);
		expect(put).not.toHaveBeenCalled();
		expect(queryByText('Payment review')).toBeNull();
		expect(await findByText('A cluster needs at least 2 instances in total.')).toBeTruthy();
	});
});

describe('ClusterForm — region rows', () => {
	const PAID = {
		id: 'plan-paid',
		deploymentDescription: 'Shared',
		performanceDescription: 'Basic',
		priceUsd: 85,
		allowedRegionIds: ['us-1', 'eu-1'],
	} as SchemaPlan;
	const CATALOG = [
		{ id: 'us-1', region: 'US', latencyDescription: 'narrow', instanceCount: 2 },
		{ id: 'eu-1', region: 'EU', latencyDescription: 'narrow', instanceCount: 2 },
	] as SchemaRegion[];
	const CUSTOM = {
		id: 'oreg-1',
		organizationId: 'org-1',
		name: 'EU edge',
		placement: { gcp: ['europe-west1-b'] },
		fallbackGroup: null,
		active: true,
	};
	const TRIAL_US = {
		id: 'cgr-trial',
		organizationId: 'org-1',
		source: 'trial',
		status: 'ACTIVE',
		isActive: true,
		allowedRegionIds: ['us-1'],
	} as unknown as ClusterGrant;

	function renderRows(
		regionPlans: { regionId: string; quantity?: number }[],
		{ clusterId, grant, startOffOnBilling = false, performanceDescription = 'Basic', dedicated = [] }: {
			clusterId?: string;
			grant?: ClusterGrant;
			startOffOnBilling?: boolean;
			performanceDescription?: string;
			dedicated?: SchemaRegion[];
		} = {},
	) {
		const organization = {
			id: 'org-1',
			type: ENTERPRISE,
			unboundGrants: grant ? [grant] : [],
		} as unknown as Organization;
		const queryClient = newQueryClient();
		queryClient.setQueryData(['org-1'], organization);
		return render(
			<QueryClientProvider client={queryClient}>
				<ClusterForm
					alreadyUsingFree={false}
					clusterId={clusterId}
					currentRegions={[]}
					defaultValues={{
						clusterName: 'my-cluster',
						abbreviatedName: '',
						version: '5.0.2',
						deploymentDescription: 'Shared',
						performanceDescription,
						regionPlans,
						instances: [],
						grantId: grant?.id,
					}}
					deploymentToPerformanceToPlan={{ Shared: { Basic: PAID } }}
					harperVersions={undefined}
					mode={undefined}
					organization={organization}
					organizationId="org-1"
					organizationRegions={[CUSTOM]}
					canUseCustomRegions={true}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={[PAID]}
					regionLocationsColocated={CATALOG}
					regionLocationsDedicated={dedicated}
					setSavedClusterState={vi.fn()}
					startOffOnBilling={startOffOnBilling}
				/>
			</QueryClientProvider>,
		);
	}

	// The Units item is a three-row subgrid; a fourth child would be placed on top of the helper.
	it('keeps the Units error beside its instance count, not on top of it', async () => {
		const { findByText } = renderRows([{ regionId: 'oreg-1', quantity: 1 }]);
		const message = await findByText('A cluster needs at least 2 instances in total.');
		const unitsItem = message.closest('[data-slot="form-item"]')!;
		expect(unitsItem.children).toHaveLength(3);
		expect(message.parentElement!.textContent).toContain('1 instance');
	});

	it("does not count a custom row against the plan's one catalog region", async () => {
		put.mockReturnValue(new Promise(() => {}));
		const { findByRole } = renderRows([{ regionId: 'oreg-1', quantity: 1 }, { regionId: 'us-1' }], {
			clusterId: 'clu-1',
			startOffOnBilling: true,
		});
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(submit);

		await waitFor(() => expect(put).toHaveBeenCalled());
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('sends a scaling edit as region plans alone, never a version or an immediate restart', async () => {
		put.mockReturnValue(new Promise(() => {}));
		const { findByRole } = renderRows([{ regionId: 'oreg-1', quantity: 2 }], {
			clusterId: 'clu-1',
			startOffOnBilling: true,
		});
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(submit);

		await waitFor(() => expect(put).toHaveBeenCalled());
		expect(put.mock.calls.at(-1)?.[1]).toStrictEqual({
			regionPlans: [{ planId: PAID.id, regionId: 'oreg-1', quantity: 2 }],
		});
	});

	it('opens the Scaling page on the update central manager started, and says billing follows it', async () => {
		put.mockResolvedValue({ data: { id: 'clu-1', workflowId: 'wf-9' } });
		const { findByRole } = renderRows([{ regionId: 'oreg-1', quantity: 2 }], {
			clusterId: 'clu-1',
			startOffOnBilling: true,
		});
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(submit);

		await waitFor(() =>
			expect(useNavigate()).toHaveBeenCalledWith(
				expect.objectContaining({ to: expect.stringMatching(/\/clu-1\/scaling$/), search: { workflow: 'wf-9' } }),
			)
		);
		expect(toast.success).toHaveBeenCalledWith(
			'Cluster Update Started',
			expect.objectContaining({ description: 'Plans and billing change once the update completes.' }),
		);
	});

	it('still allows only one catalog region on that plan', async () => {
		const { findByText } = renderRows([{ regionId: 'oreg-1', quantity: 1 }, { regionId: 'us-1' }, {
			regionId: 'eu-1',
		}], { clusterId: 'clu-1' });

		expect(await findByText('You can only select one region with this performance tier!')).toBeTruthy();
	});

	it("refuses a custom region outside the voucher's regions", async () => {
		const { findByText } = renderRows([{ regionId: 'oreg-1', quantity: 2 }], { grant: TRIAL_US });

		expect(await findByText('This custom region is not covered by the selected voucher.')).toBeTruthy();
	});

	it('keeps a region the catalog no longer lists, and reports it instead of blanking the row', async () => {
		const { findByText } = renderRows([{ regionId: 'gone-1' }, { regionId: 'oreg-1', quantity: 1 }], {
			clusterId: 'clu-1',
		});

		expect(await findByText('This region is not currently available. Contact us to move this cluster.')).toBeTruthy();
	});

	it('never swaps a row for a sibling tier when only the catalog changed, not the deployment', async () => {
		const { findByText } = renderRows([{ regionId: 'us-ded' }, { regionId: 'oreg-1', quantity: 1 }], {
			clusterId: 'clu-1',
			dedicated: [{ id: 'us-ded', region: 'US', latencyDescription: 'narrow', instanceCount: 2 }] as SchemaRegion[],
		});

		expect(await findByText('This region is not currently available. Contact us to move this cluster.')).toBeTruthy();
	});

	it('a withdrawn performance tier sends payment review back instead of throwing with the submit locked', async () => {
		const { findByRole } = renderRows([{ regionId: 'us-1' }, { regionId: 'oreg-1', quantity: 1 }], {
			clusterId: 'clu-1',
			startOffOnBilling: true,
			performanceDescription: 'Retired',
		});
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(submit);
		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('Some cluster details are no longer valid. Please review them.')
		);
		expect(put).not.toHaveBeenCalled();
	});

	it('accepts a custom region the voucher lists', async () => {
		const { findByText, queryByText } = renderRows([{ regionId: 'oreg-1', quantity: 1 }], {
			grant: { ...TRIAL_US, allowedRegionIds: ['us-1', 'oreg-1'] } as ClusterGrant,
		});

		// The floor's message shows the rows were validated.
		expect(await findByText('A cluster needs at least 2 instances in total.')).toBeTruthy();
		expect(queryByText('This custom region is not covered by the selected voucher.')).toBeNull();
	});
});

describe('ClusterBilling', () => {
	it('shows a refused edit above its buttons', () => {
		const queryClient = newQueryClient();
		queryClient.setQueryData(['org-1'], { id: 'org-1', type: ENTERPRISE } as Organization);
		get.mockReturnValue(new Promise(() => {}));
		const { getByText } = render(
			<QueryClientProvider client={queryClient}>
				<ClusterBilling
					clusterId="clu-1"
					isPending={false}
					onGoBackToDetails={vi.fn()}
					onSaveStateForBillingRedirect={vi.fn()}
					organizationId="org-1"
					selectedPlan={plan}
					submitError={refusal}
				/>
			</QueryClientProvider>,
		);

		expect(getByText(refusal).getAttribute('role')).toBe('alert');
	});
});

describe('ClusterForm — instances at a time', () => {
	beforeAll(() => {
		Object.assign(Element.prototype, {
			hasPointerCapture: () => false,
			setPointerCapture: () => {},
			releasePointerCapture: () => {},
			scrollIntoView: () => {},
		});
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	});

	it('sends the chosen batch size with the version, offering up to the maximum', async () => {
		put.mockReturnValue(new Promise(() => {}));
		const { findByRole, getAllByRole, getByRole } = render(versionForm('5.0.2', newQueryClient(), partial, 3));
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));

		fireEvent.click(getByRole('combobox', { name: 'Instances at a time' }));
		expect(getAllByRole('option').map((option) => option.textContent)).toEqual(['1', '2', '3']);
		fireEvent.click(getByRole('option', { name: '3' }));
		fireEvent.click(submit);

		await waitFor(() =>
			expect(put).toHaveBeenCalledWith('/Cluster/clu-1', expect.objectContaining({ version: '5.0.2', batchSize: 3 }), {
				timeout: 0,
			})
		);
	});

	it('submits against the latest maximum when a cluster read lowers it after the choice', async () => {
		put.mockReturnValue(new Promise(() => {}));
		const queryClient = newQueryClient();
		const { findByRole, getByRole, rerender } = render(versionForm('5.0.2', queryClient, partial, 3));
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		fireEvent.click(getByRole('combobox', { name: 'Instances at a time' }));
		fireEvent.click(getByRole('option', { name: '3' }));

		rerender(versionForm('5.0.2', queryClient, partial, 2));
		fireEvent.click(submit);

		await waitFor(() => expect(put).toHaveBeenCalled());
		expect(put.mock.calls[0][1]).toMatchObject({ version: '5.0.2', batchSize: 2 });
	});

	it('keeps submit off when a batch size is picked before a version, without flagging the untouched picker', async () => {
		const { findByRole, getByRole, getByText, queryByText } = render(
			versionForm('', newQueryClient(), { ...partial, ambiguous: true }, 3, {
				value: [{ name: 'stable', version: '5.0.2' }, { name: 'previous', version: '5.0.1' }],
			} as HarperVersionsResponse),
		);
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		expect(getByText('Choose Version')).toBeTruthy();
		await act(async () => {});
		expect(queryByText('Choose a Harper version.')).toBeNull();
		fireEvent.click(getByRole('combobox', { name: 'Instances at a time' }));
		fireEvent.click(getByRole('option', { name: '2' }));

		await act(async () => {});
		expect(submit.disabled).toBe(true);
	});

	it('offers no choice and sends no batch size when only one at a time is allowed', async () => {
		put.mockReturnValue(new Promise(() => {}));
		const { findByRole, queryByRole } = render(versionForm('5.0.2', newQueryClient(), partial, 1));
		const submit = await findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		expect(queryByRole('combobox', { name: 'Instances at a time' })).toBeNull();

		fireEvent.click(submit);

		await waitFor(() => expect(put).toHaveBeenCalled());
		expect(put.mock.calls[0][1]).not.toHaveProperty('batchSize');
	});
});
