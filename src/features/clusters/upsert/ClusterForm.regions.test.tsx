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
		regionDefaultedByForm,
		regionLocations = regions,
		planTypes = plans,
		queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
	}: {
		clusterId?: string;
		currentPlanId?: string;
		currentRegions?: RegionCohort[];
		organizationRegions?: OrganizationRegion[];
		canUseCustomRegions?: boolean;
		lockedOrganizationRegionIds?: string[];
		regionDefaultedByForm?: boolean;
		regionLocations?: SchemaRegion[];
		planTypes?: SchemaPlan[];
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
				deploymentToPerformanceToPlan={groupThenKeyBy(planTypes, 'deploymentDescription', 'performanceDescription')}
				harperVersions={{ name: 'versions', description: '', value: [{ name: 'stable', version: '5.2.13' }] }}
				mode={undefined}
				organization={organization}
				organizationId="org-a"
				organizationRegions={organizationRegions}
				canUseCustomRegions={canUseCustomRegions}
				canDefineCustomRegions={false}
				lockedOrganizationRegionIds={lockedOrganizationRegionIds}
				partialUpgrade={null}
				planTypes={planTypes}
				regionLocationsColocated={[...regionLocations]}
				regionLocationsDedicated={[...regionLocations]}
				regionDefaultedByForm={regionDefaultedByForm}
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

describe('ClusterForm — regions with room for the plan', () => {
	const noRoomMessage = 'No host here has room for this performance tier right now. Choose another region or latency.';
	const withRoomOnlyIn = (...ids: string[]) =>
		get.mockImplementation(async (_url: string, { params }: { params: { planId?: string } }) => ({
			data: params.planId ? regions.filter(region => ids.includes(region.id)) : regions,
		}));
	const planRequest = () => get.mock.calls.find(([url, { params }]) => url === '/Region/' && params.planId)?.[1].params;
	async function awaitPlanRoom() {
		await waitFor(() => expect(planRequest()).toBeDefined());
		await act(async () => {
			await Promise.allSettled(get.mock.results.map(result => result.value));
			await new Promise(resolve => setTimeout(resolve, 0));
		});
	}

	it('asks central-manager for the selected colocated plan, and greys out a region without room', async () => {
		withRoomOnlyIn('us-small', 'us-medium', 'ap-small', 'ap-medium');
		renderForm({ regionPlans: [{ regionId: 'us-small' }] });

		await waitFor(() =>
			expect(planRequest()).toEqual({ availableHosts: true, organizationId: 'org-a', planId: 'medium' })
		);
		await act(async () => {
			fireEvent.click(screen.getAllByRole('combobox').find(combobox => combobox.textContent === 'US')!);
		});

		await waitFor(() =>
			expect(screen.getByRole('option', { name: /^Europe/ }).getAttribute('aria-disabled')).toBe('true')
		);
		expect(screen.getByRole('option', { name: /^Europe/ }).textContent).toContain('no room for this tier right now');
		expect(screen.getByRole('option', { name: /^Asia/ }).getAttribute('aria-disabled')).toBeNull();
	});

	it('greys out a latency tier without room', async () => {
		withRoomOnlyIn('us-small', 'eu-small', 'ap-small');
		renderForm({ regionPlans: [{ regionId: 'us-small' }] });
		await awaitPlanRoom();

		await act(async () => {
			fireEvent.click(
				screen.getAllByRole('combobox').find(combobox => combobox.textContent === '90ms, small distribution')!,
			);
		});

		await waitFor(() =>
			expect(screen.getByRole('option', { name: /^70ms/ }).getAttribute('aria-disabled')).toBe('true')
		);
		expect(screen.getByRole('option', { name: /^90ms/ }).getAttribute('aria-disabled')).toBeNull();
	});

	it('gives a region the tier excludes only that reason', async () => {
		withRoomOnlyIn('us-small');
		renderForm({ performanceDescription: 'Free tier', regionPlans: [{ regionId: 'us-small' }] });
		await awaitPlanRoom();

		await act(async () => {
			fireEvent.click(screen.getAllByRole('combobox').find(combobox => combobox.textContent === 'US')!);
		});

		expect(screen.getByRole('option', { name: /^Asia/ }).getAttribute('aria-disabled')).toBe('true');
		expect(screen.getByRole('option', { name: /^Asia/ }).textContent).not.toContain('no room for this tier right now');
		expect(screen.getByRole('option', { name: /^Europe/ }).textContent).toContain('no room for this tier right now');
	});

	it('refuses a region the tier excludes for that reason only', async () => {
		withRoomOnlyIn('us-small');
		renderForm({
			performanceDescription: 'Free tier',
			regionPlans: [{ regionId: 'us-small' }, { regionId: 'ap-small' }],
		});

		expect(await screen.findByText('This region is not available with the selected performance tier!')).toBeTruthy();
		await awaitPlanRoom();
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});

	it('refuses a chosen region without room', async () => {
		withRoomOnlyIn('us-small', 'us-medium');
		renderForm({ regionPlans: [{ regionId: 'eu-medium' }] });

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(submitButton().disabled).toBe(true);
	});

	it('adds the next region that has room', async () => {
		withRoomOnlyIn('us-small', 'ap-small');
		renderForm({ regionPlans: [{ regionId: 'us-small' }] });
		await awaitPlanRoom();

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
		});

		expect(selectedRegionPlans()).toEqual(['US / 90ms, small distribution', 'Asia / 170ms, small distribution']);
	});

	it('picks a latency with room when a region is chosen', async () => {
		withRoomOnlyIn('us-small', 'eu-medium');
		renderForm({ regionPlans: [{ regionId: 'us-small' }] });
		await awaitPlanRoom();

		await pickOption('US', 'Europe');

		expect(selectedRegionPlans()).toEqual(['Europe / 45ms, medium distribution']);
	});

	it('greys out a region whose only tier the plan allows is full', async () => {
		withRoomOnlyIn('us-small', 'eu-medium');
		renderForm({ performanceDescription: 'Free tier', regionPlans: [{ regionId: 'us-small' }] });
		await awaitPlanRoom();

		await act(async () => {
			fireEvent.click(screen.getAllByRole('combobox').find(combobox => combobox.textContent === 'US')!);
		});

		expect(screen.getByRole('option', { name: /^Europe/ }).getAttribute('aria-disabled')).toBe('true');
		expect(screen.getByRole('option', { name: /^Europe/ }).textContent).toContain('no room for this tier right now');
	});

	it('stops refusing a region once a refresh of the check fails', async () => {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		withRoomOnlyIn('us-small');
		renderForm({ regionPlans: [{ regionId: 'eu-medium' }] }, { queryClient });
		expect(await screen.findByText(noRoomMessage)).toBeTruthy();

		get.mockRejectedValue(new Error('boom'));
		await act(async () => {
			await queryClient.refetchQueries();
		});

		await waitFor(() => expect(screen.queryByText(noRoomMessage)).toBeNull());
	});

	it("keeps an edit's disabled check off the catalog's query", () => {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		renderForm({ regionPlans: [{ regionId: 'us-small' }] }, {
			clusterId: 'clu-a',
			currentRegions: [{ key: 'US', name: 'US' }],
			queryClient,
		});

		const catalogKey = getRegionLocationsOptions({ organizationId: 'org-a', availableHosts: true }).queryKey;
		expect(queryClient.getQueryCache().find({ queryKey: catalogKey, exact: true })).toBeUndefined();
	});

	it('moves a region the tier excludes to an allowed one with room, once the room is known', async () => {
		withRoomOnlyIn('eu-small');
		renderForm({ performanceDescription: 'Free tier', regionPlans: [{ regionId: 'ap-small' }] });

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']));
	});

	it('keeps the chosen region when the tier allows it, even with no room there', async () => {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const freeRoomKey = [
			...getRegionLocationsOptions({ organizationId: 'org-a', availableHosts: true, planId: 'free' }).queryKey,
			'planRoom',
		];
		queryClient.setQueryData(freeRoomKey, regions.filter(region => region.id === 'eu-small'));
		withRoomOnlyIn('eu-small');
		renderForm({ performanceDescription: 'Free tier', regionPlans: [{ regionId: 'us-medium' }] }, { queryClient });

		await waitFor(() => expect(selectedRegionPlans()).toHaveLength(1));
		expect(selectedRegionPlans()[0]).toMatch(/^US.* \/ 90ms, small distribution/);
		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
	});

	it('moves a region the tier excludes as before when the check fails', async () => {
		get.mockImplementation(async (_url: string, { params }: { params: { planId?: string } }) => {
			if (params.planId) {
				throw new Error('boom');
			}
			return { data: regions };
		});
		renderForm({ performanceDescription: 'Free tier', regionPlans: [{ regionId: 'ap-small' }] });

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['US / 90ms, small distribution']));
	});

	it('greys out nothing when the check fails', async () => {
		get.mockRejectedValue(new Error('boom'));
		renderForm({ regionPlans: [{ regionId: 'eu-medium' }] });
		await awaitPlanRoom();

		await waitFor(() => expect(submitButton().disabled).toBe(false));
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});

	it('does not check an edit', async () => {
		withRoomOnlyIn();
		renderForm({ regionPlans: [{ regionId: 'us-small' }] }, {
			clusterId: 'clu-a',
			currentRegions: [{ key: 'US', name: 'US' }],
		});

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
		});

		expect(planRequest()).toBeUndefined();
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});
});

describe('ClusterForm — a default region without room for the plan (#2266)', () => {
	const noRoomMessage = 'No host here has room for this performance tier right now. Choose another region or latency.';
	const withGlobal = [
		...regions,
		{ id: 'global-small', region: 'Global', latencyDescription: '83ms, small distribution', instanceCount: 6 },
	] as SchemaRegion[];
	const withRoomByPlan = (roomByPlan: Record<string, string[]>) =>
		get.mockImplementation(async (_url: string, { params }: { params: { planId?: string } }) => ({
			data: params.planId ? withGlobal.filter(region => roomByPlan[params.planId!]?.includes(region.id)) : withGlobal,
		}));
	const renderDefault = (
		options: { regionDefaultedByForm?: boolean; queryClient?: QueryClient; planTypes?: SchemaPlan[] } = {},
		values: Partial<UpsertClusterSchemaType> = {},
	) =>
		renderForm({ regionPlans: [{ regionId: 'us-small' }], ...values }, {
			regionLocations: withGlobal,
			regionDefaultedByForm: true,
			...options,
		});
	const awaitRoomFor = (planId: string) =>
		waitFor(() => expect(get.mock.calls.some(([, { params }]) => params.planId === planId)).toBe(true));

	it('moves to another latency of the same region first', async () => {
		withRoomByPlan({ medium: ['us-medium', 'global-small'] });
		renderDefault();

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['US / 70ms, medium distribution']));
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});

	it('moves to Global when its region is full', async () => {
		withRoomByPlan({ medium: ['ap-small', 'global-small'] });
		renderDefault();

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Global / 83ms, small distribution']));
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});

	it('moves to any region with room when Global is full too', async () => {
		withRoomByPlan({ medium: ['ap-medium'] });
		renderDefault();

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Asia / 140ms, medium distribution']));
	});

	it('stays put when no region has room', async () => {
		withRoomByPlan({ medium: [] });
		renderDefault();

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(selectedRegionPlans()[0]).toMatch(/^US.* \/ 90ms, small distribution/);
	});

	it('leaves a region the form did not choose, such as a draft', async () => {
		withRoomByPlan({ medium: ['global-small'] });
		renderDefault({ regionDefaultedByForm: false });

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(selectedRegionPlans()[0]).toMatch(/^US.* \/ 90ms, small distribution/);
	});

	it('leaves a region the user picked once the plan changes', async () => {
		withRoomByPlan({ medium: ['us-small', 'eu-small', 'global-small'], free: ['us-small'] });
		renderDefault();
		await awaitRoomFor('medium');

		await pickOption('US', 'Europe');
		await pickOption('Medium tier', 'Free tier');

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(selectedRegionPlans()[0]).toMatch(/^Europe.* \/ 60ms, small distribution/);
	});

	it('moves the default again when the plan changes', async () => {
		withRoomByPlan({ medium: ['us-small'], free: ['eu-small'] });
		renderDefault();
		await awaitRoomFor('medium');

		await pickOption('Medium tier', 'Free tier');

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Europe / 60ms, small distribution']));
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});
	it('checks only the regions when it moves, so an untyped name is not flagged', async () => {
		withRoomByPlan({ medium: ['global-small'] });
		renderDefault({}, { clusterName: '' });

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Global / 83ms, small distribution']));
		expect(screen.queryByText('Please enter a cluster name.')).toBeNull();
	});

	it('leaves the default region once the user picks it back', async () => {
		withRoomByPlan({ medium: ['us-small', 'eu-small'], free: ['eu-small'] });
		renderDefault();
		await awaitRoomFor('medium');

		await pickOption('US', 'Europe');
		await pickOption('Europe', 'US');
		await pickOption('Medium tier', 'Free tier');

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(selectedRegionPlans()[0]).toMatch(/^US.* \/ 90ms, small distribution/);
	});

	it('does not move the default when a refetch finds it full', async () => {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		withRoomByPlan({ medium: ['us-small', 'global-small'] });
		renderDefault({ queryClient });
		await awaitRoomFor('medium');
		await act(async () => {
			await Promise.allSettled(get.mock.results.map(result => result.value));
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		expect(screen.queryByText(noRoomMessage)).toBeNull();

		withRoomByPlan({ medium: ['global-small'] });
		await act(async () => {
			await queryClient.refetchQueries();
		});

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(selectedRegionPlans()[0]).toMatch(/^US.* \/ 90ms, small distribution/);
	});
	it('spends an answer that lands on two rows, so removing one later does not move the default', async () => {
		let answerRoom: (ids: string[]) => void = () => {};
		get.mockImplementation((_url: string, { params }: { params: { planId?: string } }) =>
			params.planId
				? new Promise(resolve => {
					answerRoom = ids => resolve({ data: withGlobal.filter(region => ids.includes(region.id)) });
				})
				: Promise.resolve({ data: withGlobal })
		);
		renderDefault();
		await awaitRoomFor('medium');

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Add Additional Region Usage' }));
		});
		await act(async () => {
			answerRoom(['global-small', 'eu-small']);
		});
		// The form must take the answer while both rows are there: one that lands after the removal moves the default.
		await screen.findAllByText(noRoomMessage);
		await removeRegion(1);

		expect(await screen.findByText(noRoomMessage)).toBeTruthy();
		expect(selectedRegionPlans()[0]).toMatch(/^US.* \/ 90ms, small distribution/);
	});
	it('moves a default placed again after a round trip through Self-Hosted', async () => {
		const selfHosted = {
			id: 'self',
			deploymentType: 'self-hosted',
			deploymentDescription: 'Self-Hosted',
			// Shared with the colocated tier, so the room answer is cached in the commit that places the default.
			performanceDescription: 'Medium tier',
			priceUsd: 0,
		} as SchemaPlan;
		withRoomByPlan({ medium: ['global-small'] });
		renderDefault({ planTypes: [plans[1], selfHosted] });
		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Global / 83ms, small distribution']));

		const deployment = () =>
			screen.getByText('Harper Deployment').closest('[data-slot="form-item"]')!
				.querySelector('[data-slot="select-trigger"]')!;
		for (const option of ['Self-Hosted', 'Colocated']) {
			await act(async () => fireEvent.keyDown(deployment(), { key: 'ArrowDown' }));
			await act(async () =>
				fireEvent.keyDown(screen.getByRole('option', { name: new RegExp(option) }), { key: 'Enter' })
			);
		}

		await waitFor(() => expect(selectedRegionPlans()).toEqual(['Global / 83ms, small distribution']));
		expect(screen.queryByText(noRoomMessage)).toBeNull();
	});
});
