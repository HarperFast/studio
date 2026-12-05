/** @vitest-environment jsdom */
import type { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import type { Organization, OrganizationRegion } from '@/integrations/api/api.patch';
import { groupThenKeyBy } from '@/lib/groupThenKeyBy';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRegionLocationsOptions } from '../queries/getRegionLocationsQuery';
import { ClusterForm } from './ClusterForm';
import type { RegionCohort } from './lib/describeRegionSwap';
import { buildRegionLookup } from './lib/regionLookup';
import { buildRegionPlanDefaults, migrateDraftRegionPlans } from './lib/regionPlanDefaults';
import type { RegionPlanEntry, UpsertClusterSchemaType } from './upsertClusterSchema';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, put: vi.fn(), post: vi.fn() } }));

vi.mock('@tanstack/react-router', () => {
	const router = { invalidate: vi.fn() };
	const navigate = vi.fn();
	return { useNavigate: () => navigate, useRouter: () => router };
});

const regions: SchemaRegion[] = [
	{ id: 'us-small', region: 'US', latencyDescription: '90ms, small distribution', instanceCount: 2 },
	{ id: 'us-medium', region: 'US', latencyDescription: '70ms, medium distribution', instanceCount: 4 },
	{ id: 'eu-small', region: 'Europe', latencyDescription: '60ms, small distribution', instanceCount: 2 },
	{ id: 'eu-medium', region: 'Europe', latencyDescription: '45ms, medium distribution', instanceCount: 4 },
	{ id: 'ap-small', region: 'Asia', latencyDescription: '170ms, small distribution', instanceCount: 2 },
	{ id: 'ap-medium', region: 'Asia', latencyDescription: '140ms, medium distribution', instanceCount: 4 },
] as SchemaRegion[];

const colocated = { deploymentType: 'colocated', deploymentDescription: 'Colocated' };
const plans = [
	{
		...colocated,
		id: 'free',
		performanceDescription: 'Free tier',
		priceUsd: 0,
		allowedRegionIds: ['us-small', 'eu-small'],
	},
	{ ...colocated, id: 'medium', performanceDescription: 'Medium tier', priceUsd: 250 },
] as SchemaPlan[];

const organization = { id: 'org-a', name: 'Org A', subdomain: 'org-a' } as Organization;

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});
beforeEach(() => {
	get.mockReset();
	get.mockResolvedValue({ data: regions });
});
afterEach(cleanup);

function renderForm(
	defaultValues: Partial<UpsertClusterSchemaType>,
	{
		clusterId,
		currentPlanId,
		currentRegions = [],
		organizationRegions = [],
		canUseCustomRegions = false,
		lockedOrganizationRegionIds = [],
	}: {
		clusterId?: string;
		currentPlanId?: string;
		currentRegions?: RegionCohort[];
		organizationRegions?: OrganizationRegion[];
		canUseCustomRegions?: boolean;
		lockedOrganizationRegionIds?: string[];
		queryClient?: QueryClient;
	} = {},
) {
	return render(
		<QueryClientProvider client={queryClient}>
			<ClusterForm
				alreadyUsingFree={false}
				clusterId={clusterId}
				currentPlanId={currentPlanId}
				currentRegions={currentRegions}
				defaultValues={{
					clusterName: 'Preview',
					abbreviatedName: '',
					version: '5.2.13',
					deploymentDescription: 'Colocated',
					performanceDescription: 'Medium tier',
					fqdn: '',
					instances: [],
					regionPlans: [],
					...defaultValues,
				}}
				deploymentToPerformanceToPlan={groupThenKeyBy(plans, 'deploymentDescription', 'performanceDescription')}
				harperVersions={{ name: 'versions', description: '', value: [{ name: 'stable', version: '5.2.13' }] }}
				mode={undefined}
				organization={organization}
				organizationId="org-a"
				organizationRegions={organizationRegions}
				canUseCustomRegions={canUseCustomRegions}
				canDefineCustomRegions={false}
				lockedOrganizationRegionIds={lockedOrganizationRegionIds}
				partialUpgrade={null}
				planTypes={plans}
				regionLocationsColocated={[...regions]}
				regionLocationsDedicated={[...regions]}
				setSavedClusterState={vi.fn()}
				startOffOnBilling={false}
			/>
		</QueryClientProvider>,
	);
}

// A select shows its value with any badge beside it (Premium); compare the value alone.
function shownText(element: Element | undefined) {
	const copy = element?.cloneNode(true) as Element | undefined;
	copy?.querySelectorAll('[data-slot="badge"]').forEach((badge) => badge.remove());
	return copy?.textContent;
}

// The form stores a region id, so read each row as it is shown.
function selectedRegionPlans() {
	const comboboxes = screen.getAllByRole('combobox');
	return screen.getAllByText(/^Region( \d+)?$/, { selector: 'label' }).map(label => {
		const region = label.closest('[data-slot="form-item"]')!.querySelector('[role="combobox"]')!;
		const latency = comboboxes[comboboxes.indexOf(region as HTMLElement) + 1];
		return `${shownText(region)} / ${shownText(latency)}`;
	});
}

async function removeRegion(index: number) {
	await act(async () => {
		fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[index]);
	});
}

describe('ClusterForm regions', () => {
	it('leaves the first region alone when the second is removed', async () => {
		renderForm({
			regionPlans: [
				{ regionId: 'eu-medium' },
				{ regionId: 'ap-medium' },
			],
		});

		await removeRegion(1);

		expect(selectedRegionPlans()).toEqual(['Europe / 45ms, medium distribution']);
	});

	it('keeps the first region when the second is removed on a tier that limits regions (#1275)', async () => {
		renderForm({
			performanceDescription: 'Free tier',
			regionPlans: [
				{ regionId: 'eu-medium' },
				{ regionId: 'ap-medium' },
			],
		});
		expect(selectedRegionPlans()).toEqual([
			'Europe / 45ms, medium distribution',
			'Asia / 140ms, medium distribution',
		]);

		await removeRegion(1);

		expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']);
	});

	it('keeps the surviving region when the first is removed on a tier that limits regions', async () => {
		renderForm({
			performanceDescription: 'Free tier',
			regionPlans: [
				{ regionId: 'ap-medium' },
				{ regionId: 'eu-medium' },
			],
		});

		await removeRegion(0);

		expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']);
	});

	it('leaves an allowed first region untouched on a tier that limits regions', async () => {
		renderForm({
			performanceDescription: 'Free tier',
			regionPlans: [
				{ regionId: 'eu-small' },
				{ regionId: 'ap-medium' },
			],
		});

		await removeRegion(1);

		expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']);
	});

	it('falls back to the default region only when the tier offers nothing in the chosen one', async () => {
		renderForm({
			performanceDescription: 'Free tier',
			regionPlans: [
				{ regionId: 'ap-medium' },
				{ regionId: 'eu-medium' },
			],
		});

		await removeRegion(1);

		expect(selectedRegionPlans()).toEqual(['US / 90ms, small distribution']);
	});
});

async function pickOption(currentText: string, option: string) {
	const trigger = screen.getAllByRole('combobox').find(combobox => shownText(combobox) === currentText);
	if (!trigger) {
		throw new Error(`No select is showing ${currentText}`);
	}
	await act(async () => {
		fireEvent.click(trigger);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('option', { name: option }));
	});
}

const submitButton = () =>
	screen.getByRole<HTMLButtonElement>('button', { name: /Confirm Payment Details|Edit Cluster/ });
const swapGuidance = () => screen.queryByText(/can't move out of all its current regions/);

describe('ClusterForm editing regions', () => {
	const editing = { clusterId: 'clu-a', currentRegions: [{ key: 'US', name: 'US' }] };
	const runningInUs = { regionPlans: [{ regionId: 'us-small' }] };

	it('explains the two saves a region swap takes instead of letting the update fail (#1311)', async () => {
		renderForm(runningInUs, editing);

		await pickOption('US', 'Europe');

		expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']);
		expect(swapGuidance()?.textContent).toBe(
			"A cluster can't move out of all its current regions in one update. Keep US, add Europe as an additional region and save, then remove US once that update has finished.",
		);
		expect(submitButton().disabled).toBe(true);
	});

	it('clears the guidance once a current region is kept alongside the new one', async () => {
		renderForm(runningInUs, editing);
		await pickOption('US', 'Europe');
		expect(swapGuidance()).not.toBeNull();

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
		});
		await pickOption('Asia', 'US');

		expect(swapGuidance()).toBeNull();
		expect(submitButton().disabled).toBe(false);
	});

	it('says a single-region tier cannot move in place', async () => {
		// An existing cluster is offered the free tier only while it is on it.
		renderForm({ ...runningInUs, performanceDescription: 'Free tier' }, { ...editing, currentPlanId: 'free' });

		await pickOption('US', 'Europe');

		expect(swapGuidance()?.textContent).toBe(
			"A cluster can't move out of all its current regions in one update, and this tier allows only one region, so it can't move from US to Europe. Create a new cluster in Europe instead.",
		);
	});

	it('matches a custom region by id, so a region added beside it needs no guidance', async () => {
		renderForm({ regionPlans: [{ regionId: 'oreg-edge', quantity: 1 }] }, {
			clusterId: 'clu-a',
			currentRegions: [{ key: 'oreg-edge', name: 'Edge' }],
			organizationRegions: [
				{ id: 'oreg-edge', organizationId: 'org-a', name: 'Edge', placement: { gcp: ['us-east1', 'us-west1'] } },
			],
			canUseCustomRegions: true,
		});

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
		});

		expect(swapGuidance()).toBeNull();
		expect(submitButton().disabled).toBe(false);
	});

	it('treats a tier missing from the catalog as one region, as the form does', async () => {
		renderForm({ ...runningInUs, deploymentDescription: 'Retired', performanceDescription: 'Retired tier' }, editing);

		await pickOption('US', 'Europe');

		expect(screen.queryByRole('button', { name: 'Add Additional Region Usage' })).toBeNull();
		expect(swapGuidance()?.textContent).toBe(
			"A cluster can't move out of all its current regions in one update, and this tier allows only one region, so it can't move from US to Europe. Create a new cluster in Europe instead.",
		);
	});

	it('never applies to a new cluster', async () => {
		renderForm(runningInUs);

		await pickOption('US', 'Europe');

		expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']);
		expect(swapGuidance()).toBeNull();
	});
});

describe('ClusterForm — a custom region deactivated after it was chosen (#2057)', () => {
	const inactiveMessage = 'This custom region is inactive. Choose another region.';
	const edge: OrganizationRegion = {
		id: 'oreg-edge',
		organizationId: 'org-a',
		name: 'Edge',
		placement: { gcp: ['us-east1', 'us-west1'] },
		active: false,
	};
	const lookupWith = (region: OrganizationRegion) => buildRegionLookup(regions, [region], undefined);
	// A restored value never passes through the picker, so build it the way the page does.
	const restoredDraft = (region: OrganizationRegion, entries: RegionPlanEntry[]) =>
		migrateDraftRegionPlans(entries, lookupWith(region))!;

	it('refuses one restored from a new-cluster draft', async () => {
		const regionPlans = restoredDraft(edge, [{ regionId: 'oreg-edge', quantity: 1 }]);
		expect(regionPlans).toEqual([{ regionId: 'oreg-edge', quantity: 1 }]);

		renderForm({ regionPlans }, { organizationRegions: [edge], canUseCustomRegions: true });

		expect(await screen.findByText(inactiveMessage)).toBeTruthy();
		expect(submitButton().disabled).toBe(true);
	});

	it('refuses one carried by a failed cluster being tried again', async () => {
		const { regionPlans } = buildRegionPlanDefaults(
			[{ planId: 'medium', regionId: 'oreg-edge', quantity: 1 }],
			lookupWith(edge),
		);
		expect(regionPlans).toEqual([{ regionId: 'oreg-edge', quantity: 1 }]);

		renderForm({ sourceClusterId: 'clu-failed', regionPlans }, {
			organizationRegions: [edge],
			canUseCustomRegions: true,
		});

		expect(await screen.findByText(inactiveMessage)).toBeTruthy();
		expect(submitButton().disabled).toBe(true);
	});

	it('refuses one an edit draft adds beside the regions the cluster already deploys', async () => {
		const regionPlans = restoredDraft(edge, [{ regionId: 'us-small' }, { regionId: 'oreg-edge', quantity: 1 }]);
		renderForm({ regionPlans }, {
			clusterId: 'clu-a',
			currentRegions: [{ key: 'US', name: 'US' }],
			organizationRegions: [edge],
			canUseCustomRegions: true,
		});
		expect(await screen.findByText(inactiveMessage)).toBeTruthy();

		// An unchanged edit is disabled anyway; a change shows the region is what holds it.
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
		});

		expect(screen.getAllByText(/^Region \d+$/, { selector: 'label' })).toHaveLength(3);
		expect(submitButton().disabled).toBe(true);
	});

	it.each([['a member', false], ['staff', true]])(
		'lets %s save an edit that keeps one the cluster already deploys',
		async (_who, canUseCustomRegions) => {
			renderForm({ regionPlans: [{ regionId: 'oreg-edge', quantity: 1 }] }, {
				clusterId: 'clu-a',
				currentRegions: [{ key: 'oreg-edge', name: 'Edge' }],
				organizationRegions: [edge],
				lockedOrganizationRegionIds: ['oreg-edge'],
				canUseCustomRegions,
			});

			await act(async () => {
				fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
			});

			await waitFor(() => expect(submitButton().disabled).toBe(false));
			expect(screen.queryByText(inactiveMessage)).toBeNull();
		},
	);

	it('leaves an active custom region restored the same way alone', async () => {
		const active = { ...edge, active: true };
		renderForm({ regionPlans: restoredDraft(active, [{ regionId: 'oreg-edge', quantity: 1 }]) }, {
			organizationRegions: [active],
			canUseCustomRegions: true,
		});

		await waitFor(() => expect(submitButton().disabled).toBe(false));
		expect(screen.queryByText(inactiveMessage)).toBeNull();
	});
});

describe('ClusterForm — two labels of one deployment type', () => {
	const dedicatedPlans = [
		{ id: 'ded', deploymentType: 'dedicated', deploymentDescription: 'Dedicated', performanceDescription: 'High' },
		{
			id: 'ded-mem',
			deploymentType: 'dedicated',
			deploymentDescription: 'Dedicated High-Mem',
			performanceDescription: 'High-Mem',
		},
	].map((plan) => ({ ...plan, priceUsd: 1500, planLevel: 3 })) as SchemaPlan[];
	const colocatedRegions = [regions[0]];
	const dedicatedRegions = [
		{ id: 'eu-ded', region: 'Europe', latencyDescription: '30ms, small distribution', instanceCount: 2 },
	] as SchemaRegion[];

	it('keeps a dedicated region when the customer switches to the other dedicated label', async () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ClusterForm
					alreadyUsingFree={false}
					clusterId="clu-1"
					currentPlanId="ded"
					currentDeployment={{ deploymentType: 'dedicated', deploymentDescription: 'Dedicated' }}
					currentRegions={[]}
					defaultValues={{
						clusterName: 'Preview',
						abbreviatedName: 'preview',
						version: '5.2.13',
						deploymentDescription: 'Dedicated',
						performanceDescription: 'High',
						fqdn: '',
						instances: [],
						regionPlans: [{ regionId: 'eu-ded' }],
					}}
					deploymentToPerformanceToPlan={groupThenKeyBy(
						dedicatedPlans,
						'deploymentDescription',
						'performanceDescription',
					)}
					harperVersions={{ name: 'versions', description: '', value: [{ name: 'stable', version: '5.2.13' }] }}
					mode={undefined}
					organization={organization}
					organizationId="org-a"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={dedicatedPlans}
					regionLocationsColocated={colocatedRegions}
					regionLocationsDedicated={dedicatedRegions}
					setSavedClusterState={vi.fn()}
					startOffOnBilling={false}
				/>
			</QueryClientProvider>,
		);
		await act(() => null);
		expect(selectedRegionPlans()).toEqual(['Europe / 30ms, small distribution']);

		const deployment = screen.getByText('Harper Deployment').closest('[data-slot="form-item"]')!
			.querySelector('[data-slot="select-trigger"]')!;
		await act(async () => fireEvent.keyDown(deployment, { key: 'ArrowDown' }));
		await act(async () => fireEvent.keyDown(screen.getByRole('option', { name: /High-Mem/ }), { key: 'Enter' }));

		expect(shownText(deployment)).toContain('Dedicated High-Mem');
		expect(selectedRegionPlans()).toEqual(['Europe / 30ms, small distribution']);
	});
});

describe('ClusterForm — a label the catalogue no longer lists', () => {
	const selfHostedPlans = [{
		id: 'sh',
		deploymentType: 'self-hosted',
		deploymentDescription: 'Self-Hosted',
		performanceDescription: 'Basic',
		priceUsd: 0,
	}] as SchemaPlan[];
	const dedicatedPlans = [{
		id: 'ded',
		deploymentType: 'dedicated',
		deploymentDescription: 'Dedicated',
		performanceDescription: 'High',
		priceUsd: 1500,
		planLevel: 3,
	}] as SchemaPlan[];
	const dedicatedRegions = [
		{ id: 'eu-ded', region: 'Europe', latencyDescription: '30ms, small distribution', instanceCount: 2 },
	] as SchemaRegion[];

	function formFor(catalogue: SchemaPlan[], defaultValues: Partial<UpsertClusterSchemaType>) {
		return (
			<QueryClientProvider client={new QueryClient()}>
				<ClusterForm
					alreadyUsingFree={false}
					currentRegions={[]}
					defaultValues={{
						clusterName: 'Preview',
						abbreviatedName: '',
						version: '5.2.13',
						deploymentDescription: '',
						performanceDescription: '',
						fqdn: '',
						instances: [],
						regionPlans: [],
						...defaultValues,
					}}
					deploymentToPerformanceToPlan={groupThenKeyBy(catalogue, 'deploymentDescription', 'performanceDescription')}
					harperVersions={{ name: 'versions', description: '', value: [{ name: 'stable', version: '5.2.13' }] }}
					mode={undefined}
					organization={organization}
					organizationId="org-a"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={catalogue}
					regionLocationsColocated={regions.filter((region) => region.region === 'US')}
					regionLocationsDedicated={dedicatedRegions}
					setSavedClusterState={vi.fn()}
					startOffOnBilling={false}
				/>
			</QueryClientProvider>
		);
	}

	it('keeps a self-hosted form’s hosts while its label is missing', async () => {
		const values: Partial<UpsertClusterSchemaType> = {
			deploymentDescription: 'Self-Hosted',
			performanceDescription: 'Basic',
			instances: [{ secure: 'true', fqdn: 'node-1.example.com', port: 9925 }],
		};
		const { rerender } = render(formFor([...plans, ...selfHostedPlans], values));
		await act(() => null);
		expect(screen.getByLabelText('Host Name')).toHaveProperty('value', 'node-1.example.com');

		rerender(formFor(plans, values));
		await act(() => null);
		rerender(formFor([...plans, ...selfHostedPlans], values));
		await act(() => null);

		expect(screen.getByLabelText('Host Name')).toHaveProperty('value', 'node-1.example.com');
	});

	it('keeps a dedicated form’s region while its label is missing', async () => {
		const values = {
			deploymentDescription: 'Dedicated',
			performanceDescription: 'High',
			regionPlans: [{ regionId: 'eu-ded' }],
		};
		const { rerender } = render(formFor([...plans, ...dedicatedPlans], values));
		await act(() => null);
		expect(selectedRegionPlans()).toEqual(['Europe / 30ms, small distribution']);

		rerender(formFor(plans, values));
		await act(() => null);
		rerender(formFor([...plans, ...dedicatedPlans], values));
		await act(() => null);

		expect(selectedRegionPlans()).toEqual(['Europe / 30ms, small distribution']);
	});
});
