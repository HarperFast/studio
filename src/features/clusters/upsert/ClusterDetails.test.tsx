/**
 * @vitest-environment jsdom
 *
 * The cluster editor had no test that mounted it. A temporal-dead-zone crash shipped in this
 * feature behind a fully green suite, and a review's mutation pass then found the plan filter and
 * the region lock could both be reverted without a single failure. These are the behaviour-level
 * tests those mutants should have hit.
 */
import { Form } from '@/components/ui/form/Form';
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { zodResolver } from '@hookform/resolvers/zod';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act, ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClusterDetails } from './ClusterDetails';
import { buildRegionLookup } from './lib/regionLookup';
import { UpsertClusterSchema, UpsertClusterSchemaType } from './upsertClusterSchema';

// The bare Voucher ID field is staff-gated; everything else from this module stays real. Read
// at call time so a test can drop to a plain member.
let staff = true;
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useStaffPermission: () => staff,
}));

// Stands in for the promo field: the editor only needs its busy signal.
vi.mock('@/features/clusters/upsert/fields/ClusterPromoCode', () => ({
	ClusterPromoCode: ({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) => (
		<>
			<button type="button" onClick={() => onBusyChange(true)}>start redeeming</button>
			<button type="button" onClick={() => onBusyChange(false)}>finish redeeming</button>
		</>
	),
}));

afterEach(() => {
	cleanup();
	staff = true;
});

const plan = (id: string, priceUsd: number, performance: string, deployment = 'Colocated'): SchemaPlan =>
	({
		id,
		priceUsd,
		planLevel: 0,
		performanceDescription: performance,
		deploymentDescription: deployment,
		deploymentType: deployment.toLowerCase(),
	}) as SchemaPlan;

const TRIAL = plan('fabric-block-trial', 0, '30-day trial (1K read/min)');
const HOBBYIST = plan('fabric-block-hobbyist', 20, 'Hobbyist (1K read/min)');
const LEVEL_1 = plan('fabric-block-level-1', 85, 'Medium (10K read/min)');

const CATALOGUE: Record<string, Record<string, SchemaPlan>> = {
	Colocated: {
		[TRIAL.performanceDescription!]: TRIAL,
		[HOBBYIST.performanceDescription!]: HOBBYIST,
		[LEVEL_1.performanceDescription!]: LEVEL_1,
	},
	Dedicated: { 'High (100K read/min)': plan('fabric-block-dedicated-2', 1500, 'High (100K read/min)', 'Dedicated') },
};

const COLOCATED = { deploymentType: 'colocated', deploymentDescription: 'Colocated' };
const DEDICATED = { deploymentType: 'dedicated', deploymentDescription: 'Dedicated' };

const region = (id: string, name: string, latency: string): SchemaRegion =>
	({ id, region: name, latencyDescription: latency, instanceCount: 2 }) as SchemaRegion;

const REGIONS = [region('us-1', 'US', 'narrow'), region('europe-1', 'Europe', 'narrow')];
const REGION_MAP = {
	US: { narrow: REGIONS[0] },
	Europe: { narrow: REGIONS[1] },
};

function Harness(
	{ children, defaults }: { children: (form: never) => ReactNode; defaults: Partial<UpsertClusterSchemaType> },
) {
	const form = useForm<UpsertClusterSchemaType>({
		resolver: zodResolver(UpsertClusterSchema),
		mode: 'onChange',
		defaultValues: {
			clusterName: 'Test Cluster',
			abbreviatedName: 'test',
			version: '4.6.0',
			deploymentDescription: 'Colocated',
			performanceDescription: HOBBYIST.performanceDescription!,
			fqdn: '',
			instances: [],
			regionPlans: [{ regionId: 'us-1' }],
			...defaults,
		} as UpsertClusterSchemaType,
	});
	return <Form {...form}>{children(form as never)}</Form>;
}

async function mountEditor(overrides: Partial<Parameters<typeof ClusterDetails>[0]> = {}) {
	const result = render(
		<TestProvider>
			<Harness
				defaults={{
					deploymentDescription: overrides.selectedDeployment ?? 'Colocated',
					performanceDescription: overrides.selectedPerformance ?? HOBBYIST.performanceDescription!,
				}}
			>
				{(form) => (
					<ClusterDetails
						calculatedNames={{ suggestedAbbreviatedName: 'test', fullHostName: 'test.example' }}
						deploymentToPerformanceToPlan={CATALOGUE}
						form={form}
						harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
						isEnterprise={false}
						cloudProvider={undefined}
						isPending={false}
						mode={undefined}
						partialUpgrade={null}
						regionLocations={REGIONS}
						regionNameToLatencyToRegion={REGION_MAP}
						regionLookup={buildRegionLookup(REGIONS, [], undefined)}
						organizationId="org-1"
						canUseCustomRegions={false}
						canDefineCustomRegions={false}
						lockedOrganizationRegionIds={[]}
						selectedDeployment="Colocated"
						selectedPerformance={HOBBYIST.performanceDescription!}
						selectedPlan={HOBBYIST}
						totalPrice={20}
						recordLocksOn={false}
						{...overrides}
					/>
				)}
			</Harness>
		</TestProvider>,
	);
	await act(() => null);
	return result;
}

/**
 * The select for a labelled field. Radix renders its trigger as a disabled-aware button, so the
 * lock is readable straight off the DOM without opening the menu (which in jsdom needs a keyDown,
 * not a pointerDown).
 */
function selectFor(labelText: string | RegExp): HTMLElement {
	// The distribution select is labelled but not a form field of its own (the row stores a region id).
	const label = screen.getAllByText(labelText).find((node) =>
		node.closest('[data-slot="form-item"]') || node.matches('[data-slot="form-label"]')
	);
	const item = label?.closest('[data-slot="form-item"]') ?? label?.parentElement;
	const trigger = item?.querySelector('[data-slot="select-trigger"]');
	if (!trigger) { throw new Error(`no select found for label ${String(labelText)}`); }
	return trigger as HTMLElement;
}

const isLocked = (el: HTMLElement) => el.hasAttribute('disabled') || el.getAttribute('data-disabled') !== null;

/**
 * Radix Select only renders its options while open, and in jsdom a pointerDown does NOT open it —
 * ArrowDown does. Without this, asserting an option is absent passes whether or not the filter
 * that removes it works at all, which is how the plan filter survived mutation.
 */
async function openedOptions(labelText: string | RegExp): Promise<string[]> {
	fireEvent.keyDown(selectFor(labelText), { key: 'ArrowDown' });
	await act(() => null);
	return screen.getAllByRole('option').map((node) => node.textContent ?? '');
}

describe('ClusterDetails — the editor mounts', () => {
	it('renders without throwing', async () => {
		await mountEditor({ clusterId: 'clu-test' });
		expect(screen.getByText('Harper Deployment')).toBeTruthy();
		expect(document.querySelectorAll('[data-slot="select-trigger"]').length).toBeGreaterThan(0);
	});
});

describe('ClusterDetails — plans a customer may move onto', () => {
	// A trial is granted at signup and cannot be re-entered, so offering it on an existing cluster
	// advertises a change central-manager refuses.
	it('does not offer the trial when editing an existing cluster', async () => {
		await mountEditor({ clusterId: 'clu-test', currentPlanId: LEVEL_1.id });
		const options = await openedOptions(/Performance/);
		expect(options.some((text) => /30-day trial/.test(text))).toBe(false);
		// The picker is not simply empty — the paid tiers are still there.
		expect(options.some((text) => /Hobbyist/.test(text))).toBe(true);
	});

	it('offers the trial when creating a cluster', async () => {
		await mountEditor({ clusterId: undefined });
		expect((await openedOptions(/Performance/)).some((text) => /30-day trial/.test(text))).toBe(true);
	});

	// Otherwise a customer still on the trial opens the editor with nothing selected.
	it('keeps the trial listed while it is the tier being shown', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			currentPlanId: TRIAL.id,
			selectedPerformance: TRIAL.performanceDescription!,
			selectedPlan: TRIAL,
		});
		expect((await openedOptions(/Performance/)).some((text) => /30-day trial/.test(text))).toBe(true);
	});

	// Arriving from the upgrade CTA preselects Hobbyist, so the trial is not being displayed and
	// listing it only offers a move back onto a plan that cannot be re-entered.
	it('drops the trial once the selection has moved onto the upgrade target', async () => {
		await mountEditor({ clusterId: 'clu-test', currentPlanId: TRIAL.id, selectedPlan: HOBBYIST });
		expect((await openedOptions(/Performance/)).some((text) => /30-day trial/.test(text))).toBe(false);
	});
});

describe('ClusterDetails — the frozen region set', () => {
	it('disables region and distribution while the cluster is on a region-frozen plan', async () => {
		await mountEditor({ clusterId: 'clu-test', regionSetFrozen: true });
		expect(isLocked(selectFor(/^Region/))).toBe(true);
		expect(isLocked(screen.getByRole('combobox', { name: /Estimated P90 Latency, Distribution/ }))).toBe(true);
	});

	it('leaves them editable once the plan no longer freezes them', async () => {
		await mountEditor({ clusterId: 'clu-test', regionSetFrozen: false });
		expect(isLocked(selectFor(/^Region/))).toBe(false);
	});

	it('explains why the region is locked rather than presenting a dead control', async () => {
		await mountEditor({ clusterId: 'clu-test', regionSetFrozen: true });
		expect(screen.getByText(/region stays as it is while you change plans/)).toBeTruthy();
	});
});

describe('ClusterDetails — the Hobbyist deployment lock', () => {
	// D1: on the create page Hobbyist can be the default for an org that already holds a free
	// cluster; locking deployment there strands anyone who wanted Dedicated or Self-Hosted.
	it('does not lock the deployment picker when creating a cluster', async () => {
		await mountEditor({ clusterId: undefined, selectedPlan: HOBBYIST });
		expect(isLocked(selectFor('Harper Deployment'))).toBe(false);
	});

	it('locks it while editing a cluster onto Hobbyist, which is colocated-only', async () => {
		await mountEditor({ clusterId: 'clu-test', currentDeployment: COLOCATED, selectedPlan: HOBBYIST });
		expect(isLocked(selectFor('Harper Deployment'))).toBe(true);
	});

	it('offers a Hobbyist cluster the other colocated label', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: {
				...CATALOGUE,
				Shared: { Large: { ...plan('fabric-block-large', 300, 'Large', 'Shared'), deploymentType: 'colocated' } },
			},
			currentDeployment: COLOCATED,
			selectedPlan: HOBBYIST,
		});
		expect(isLocked(selectFor('Harper Deployment'))).toBe(false);
		expect(await openedOptions('Harper Deployment')).toEqual([
			expect.stringMatching(/^Colocated/),
			expect.stringMatching(/^Shared/),
		]);
	});

	// central-manager refuses any deployment change on a cluster with instances, whichever plan it moves to.
	it('locks it on the deployment the cluster runs, whatever the plan', async () => {
		await mountEditor({ clusterId: 'clu-test', currentDeployment: COLOCATED, selectedPlan: LEVEL_1 });
		expect(isLocked(selectFor('Harper Deployment'))).toBe(true);
	});

	it('leaves it open while the form holds another deployment than the cluster runs', async () => {
		await mountEditor({ clusterId: 'clu-test', currentDeployment: DEDICATED, selectedPlan: LEVEL_1 });
		expect(isLocked(selectFor('Harper Deployment'))).toBe(false);
	});

	it('leaves it open on Hobbyist while the cluster runs another deployment', async () => {
		await mountEditor({ clusterId: 'clu-test', currentDeployment: DEDICATED, selectedPlan: HOBBYIST });
		expect(isLocked(selectFor('Harper Deployment'))).toBe(false);
	});

	it('leaves it open when the cluster’s deployment is unknown', async () => {
		await mountEditor({ clusterId: 'clu-test', currentDeployment: null, selectedPlan: LEVEL_1 });
		expect(isLocked(selectFor('Harper Deployment'))).toBe(false);
	});

	it('offers the other labels of the type the cluster runs, and no other type', async () => {
		const highMem = plan('fabric-block-dedicated-highmem', 2000, 'High-Mem (100K read/min)', 'Dedicated High-Mem');
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: {
				...CATALOGUE,
				'Dedicated High-Mem': { [highMem.performanceDescription!]: { ...highMem, deploymentType: 'dedicated' } },
			},
			currentDeployment: { deploymentType: 'dedicated', deploymentDescription: 'Dedicated High-Mem' },
			selectedDeployment: 'Dedicated High-Mem',
			selectedPerformance: highMem.performanceDescription!,
			selectedPlan: highMem,
		});
		expect(isLocked(selectFor('Harper Deployment'))).toBe(false);
		expect(await openedOptions('Harper Deployment')).toEqual([
			expect.stringMatching(/^Dedicated(?! High-Mem)/),
			'Dedicated High-Mem',
		]);
	});
});

describe('ClusterDetails — labels an existing cluster may move onto', () => {
	const trialLabel = plan('fabric-block-trial', 0, '30-day trial (1K read/min)', 'Trial');
	const withTrialLabel = {
		Trial: { [trialLabel.performanceDescription!]: { ...trialLabel, deploymentType: 'colocated' } },
		Colocated: { [LEVEL_1.performanceDescription!]: LEVEL_1 },
		Dedicated: CATALOGUE.Dedicated,
	};

	it('leaves out a label holding only a tier the cluster can’t pick, and locks on the one left', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: withTrialLabel,
			currentDeployment: COLOCATED,
			currentPlanId: LEVEL_1.id,
			selectedPerformance: LEVEL_1.performanceDescription!,
			selectedPlan: LEVEL_1,
		});
		expect(isLocked(selectFor('Harper Deployment'))).toBe(true);
	});

	it('keeps the trial’s label while the cluster is on the trial and showing it', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: withTrialLabel,
			currentDeployment: { deploymentType: 'colocated', deploymentDescription: 'Trial' },
			currentPlanId: trialLabel.id,
			selectedDeployment: 'Trial',
			selectedPerformance: trialLabel.performanceDescription!,
			selectedPlan: trialLabel,
		});
		expect(await openedOptions('Harper Deployment')).toEqual([
			expect.stringMatching(/^Colocated/),
			expect.stringMatching(/^Trial/),
		]);
	});
});

describe('ClusterDetails — arriving from the upgrade CTA', () => {
	const submitButton = () =>
		screen.getAllByRole('button').find((b) => /Edit Cluster|Confirm Payment/.test(b.textContent ?? ''));

	// Preselecting the target plan makes it the form's default, so nothing is dirty — the CTA used to
	// land on a disabled button, which is the dead end it was supposed to fix.
	it('enables submit when the preselected plan differs from what the cluster runs', async () => {
		await mountEditor({ clusterId: 'clu-test', currentPlanId: TRIAL.id, selectedPlan: HOBBYIST });
		expect(submitButton()?.hasAttribute('disabled')).toBe(false);
	});

	it('leaves submit disabled when nothing has actually changed', async () => {
		await mountEditor({ clusterId: 'clu-test', currentPlanId: HOBBYIST.id, selectedPlan: HOBBYIST });
		expect(submitButton()?.hasAttribute('disabled')).toBe(true);
	});

	// The billing step's own submit requires a valid payment method, so it would block a create that
	// central-manager would have allowed on a claimed grant. Button label and destination read one
	// predicate, so the button can never promise the step it does not take.
	describe('claiming a grant on create', () => {
		it('sends a paid plan to billing when no grant is entered', async () => {
			await mountEditor();
			expect(screen.getByRole('button', { name: /Confirm Payment Details/ })).toBeTruthy();
		});

		it('holds submit while a promo code is being redeemed, so the cluster cannot go out without its voucher', async () => {
			await mountEditor({ promoCodeOrganizationId: 'org-1' });
			const submit = () => screen.getByRole('button', { name: /Confirm Payment Details/ });
			expect(submit().hasAttribute('disabled')).toBe(false);
			fireEvent.click(screen.getByRole('button', { name: 'start redeeming' }));
			expect(submit().hasAttribute('disabled')).toBe(true);
			fireEvent.click(screen.getByRole('button', { name: 'finish redeeming' }));
			expect(submit().hasAttribute('disabled')).toBe(false);
		});

		it("lists what it is handed on an existing cluster too, which the form limits to the cluster's pending comp", async () => {
			await mountEditor({ clusterId: 'clu-1', unboundGrants: [voucher('cgr-x')] });
			expect(screen.getByText('Available grants')).toBeTruthy();
			cleanup();
			await mountEditor({ clusterId: 'clu-1', unboundGrants: [] });
			expect(screen.queryByText('Available grants')).toBeNull();
		});
	});
});

const voucher = (id: string, overrides: Partial<ClusterGrant> = {}): ClusterGrant => ({
	id,
	source: 'comped',
	status: 'ACTIVE',
	isActive: true,
	startsAt: null,
	endsAt: '2026-09-30T12:00:00.000Z',
	cycleAnchor: null,
	expiryPolicy: 'comped',
	currentStage: null,
	stageUpdatedAt: null,
	allowedPlanIds: null,
	allowedRegionIds: null,
	shape: null,
	timeline: null,
	...overrides,
});

describe('ClusterDetails — plan levels central-manager refuses on edit', () => {
	const leveled = (base: SchemaPlan, planLevel: number) => ({ ...base, planLevel }) as SchemaPlan;
	const SMALL = leveled(HOBBYIST, 0);
	const MEDIUM = leveled(LEVEL_1, 1);
	const LARGE = leveled(plan('fabric-block-level-2', 300, 'Large (50K read/min)'), 2);
	const LEVELED: Record<string, Record<string, SchemaPlan>> = {
		Colocated: {
			[SMALL.performanceDescription!]: SMALL,
			[MEDIUM.performanceDescription!]: MEDIUM,
			[LARGE.performanceDescription!]: LARGE,
		},
	};
	const disabledOptions = () =>
		screen.getAllByRole('option').filter((node) => node.getAttribute('aria-disabled') === 'true').map((node) =>
			node.textContent ?? ''
		);

	it('greys out a plan below the cluster’s level, and says why', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: LEVELED,
			currentPlanId: MEDIUM.id,
			planLevelFloor: 1,
			selectedPerformance: MEDIUM.performanceDescription!,
			selectedPlan: MEDIUM,
		});
		const options = await openedOptions('Performance & Usage');
		expect(options).toHaveLength(3);
		expect(disabledOptions()).toEqual([expect.stringMatching(/^Hobbyist.*smaller plan isn’t supported yet/)]);
	});

	it('greys out nothing without a floor — creating, or a self-hosted cluster', async () => {
		await mountEditor({
			deploymentToPerformanceToPlan: LEVELED,
			selectedPerformance: MEDIUM.performanceDescription!,
			selectedPlan: MEDIUM,
		});
		await openedOptions('Performance & Usage');
		expect(disabledOptions()).toEqual([]);
	});

	// central-manager's self-hosted update path returns before the level check.
	it('leaves a self-hosted plan selectable whatever its level', async () => {
		const SELF_HOSTED = leveled(plan('fabric-self-hosted-basic', 0, 'Basic support', 'Self-Hosted'), 0);
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: { 'Self-Hosted': { [SELF_HOSTED.performanceDescription!]: SELF_HOSTED } },
			planLevelFloor: 1,
			selectedDeployment: 'Self-Hosted',
			selectedPerformance: SELF_HOSTED.performanceDescription!,
			selectedPlan: SELF_HOSTED,
		});
		await openedOptions('Support & Usage');
		expect(disabledOptions()).toEqual([]);
	});

	it('clears the tier when every tier of the deployment is below the floor, rather than keep one that names no plan', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: LEVELED,
			planLevelFloor: 3,
			selectedPerformance: MEDIUM.performanceDescription!,
			selectedPlan: MEDIUM,
		});
		expect(selectFor('Performance & Usage').textContent).toContain('Choose Tier');
	});

	it('greys out a tier whose own regions the grant never allows', async () => {
		const EU_ONLY = { ...MEDIUM, allowedRegionIds: ['europe-1'] } as SchemaPlan;
		await mountEditor({
			deploymentToPerformanceToPlan: {
				Colocated: { ...LEVELED.Colocated, [EU_ONLY.performanceDescription!]: EU_ONLY },
			},
			grantRegionIds: ['us-1'],
			selectedPerformance: SMALL.performanceDescription!,
			selectedPlan: SMALL,
		});
		await openedOptions('Performance & Usage');
		expect(disabledOptions()).toEqual([expect.stringMatching(/^Medium.*Not covered by the grant chosen above/)]);
	});

	it('moves a selection that sits below the floor onto the first plan that is allowed', async () => {
		await mountEditor({
			clusterId: 'clu-test',
			deploymentToPerformanceToPlan: LEVELED,
			planLevelFloor: 1,
			selectedPerformance: SMALL.performanceDescription!,
			selectedPlan: SMALL,
		});
		expect(selectFor('Performance & Usage').textContent).toMatch(/^Medium/);
	});
});

describe('ClusterDetails — choosing a grant on create', () => {
	const COMPED = voucher('cgr-comped', { shape: [{ planId: LEVEL_1.id, regionId: 'us-1' }] });
	const TRIAL_VOUCHER = voucher('cgr-trial', {
		source: 'trial',
		endsAt: '2026-10-04T12:00:00.000Z',
		expiryPolicy: 'consumer-trial',
	});

	it('lists what the organization may redeem, for any member who can create', async () => {
		staff = false;
		await mountEditor({ unboundGrants: [COMPED, TRIAL_VOUCHER] });
		const options = await openedOptions('Available grants');
		expect(options[0]).toBe("Don't use a grant");
		expect(options.some((o) => o.startsWith('Complimentary plan · ends September 30'))).toBe(true);
		expect(options.some((o) => o.startsWith('Trial · ends October 4'))).toBe(true);
	});

	it('skips the billing step once a voucher is picked, and says what it covers', async () => {
		staff = false;
		await mountEditor({ unboundGrants: [COMPED] });
		await openedOptions('Available grants');
		fireEvent.keyDown(screen.getByRole('option', { name: /Complimentary plan/ }), { key: 'Enter' });
		await act(() => null);
		expect(screen.getByRole('button', { name: /Create New Cluster/ })).toBeTruthy();
		expect(screen.getByText('Exactly Medium (10K read/min) in US')).toBeTruthy();
	});

	// Only organizations holding an unclaimed grant see the field — staff included; there is no bare id box.
	it('shows nothing when there is nothing to claim, for staff and members alike', async () => {
		await mountEditor({ unboundGrants: [] });
		expect(screen.queryByText('Available grants')).toBeNull();
		expect(screen.queryByLabelText('Voucher ID')).toBeNull();
		staff = false;
		cleanup();
		await mountEditor({ unboundGrants: [] });
		expect(screen.queryByText('Available grants')).toBeNull();
	});

	it('leads the deployment card, ahead of the pickers a grant can set, with help on what it does', async () => {
		await mountEditor({ unboundGrants: [COMPED] });
		const grants = screen.getByRole('combobox', { name: 'Available grants' });
		const deployment = screen.getByText('Harper Deployment');
		expect(grants.compareDocumentPosition(deployment) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getByRole('button', { name: 'About available grants' })).toBeTruthy();
	});

	it('says a scoped grant sets the plan and regions', async () => {
		await mountEditor({ unboundGrants: [COMPED] });
		await openedOptions('Available grants');
		fireEvent.keyDown(screen.getByRole('option', { name: /Complimentary plan/ }), { key: 'Enter' });
		await act(() => null);
		expect(screen.getByText(/This grant sets the plan and regions below/)).toBeTruthy();
	});
});

describe('ClusterDetails — locked by a scoped grant', () => {
	it('locks deployment, performance and region while a scoped grant is selected', async () => {
		await mountEditor({ lockedByGrant: true });
		expect(isLocked(selectFor(/Deployment/))).toBe(true);
		expect(isLocked(selectFor(/Performance/))).toBe(true);
		expect(isLocked(selectFor(/^Region/))).toBe(true);
		expect(screen.getByText(/Set by the grant chosen above/)).toBeTruthy();
	});

	it('leaves them editable otherwise', async () => {
		await mountEditor({ lockedByGrant: false });
		expect(isLocked(selectFor(/Deployment/))).toBe(false);
		expect(isLocked(selectFor(/Performance/))).toBe(false);
		expect(isLocked(selectFor(/^Region/))).toBe(false);
	});
});

describe('ClusterDetails — while a submit is in flight', () => {
	const DEDICATED = plan('fabric-block-dedicated-2', 1500, 'High (100K read/min)', 'Dedicated');
	const submitButton = () => screen.getByRole('button', { name: /Create New Cluster|Confirm Payment Details/ });

	it('spins the submit button and says the dedicated hosts are being set up', async () => {
		await mountEditor({ isPending: true, selectedPlan: DEDICATED });
		expect(submitButton().querySelector('.animate-spin')).toBeTruthy();
		expect(screen.getByRole('status').textContent).toMatch(/Setting up dedicated hosts/);
	});

	it('spins without the hosts note for a colocated plan', async () => {
		await mountEditor({ isPending: true });
		expect(submitButton().querySelector('.animate-spin')).toBeTruthy();
		expect(screen.queryByText(/Setting up dedicated hosts/)).toBeNull();
	});

	it('builds no hosts on a version upgrade, so it says nothing about them', async () => {
		await mountEditor({ clusterId: 'clu-test', mode: 'version', isPending: true, selectedPlan: DEDICATED });
		expect(screen.queryByText(/Setting up dedicated hosts/)).toBeNull();
	});

	it('shows neither when nothing is in flight', async () => {
		await mountEditor({ selectedPlan: DEDICATED });
		expect(submitButton().querySelector('.animate-spin')).toBeNull();
		expect(screen.queryByText(/Setting up dedicated hosts/)).toBeNull();
	});
});

describe('ClusterDetails — immediate restart', () => {
	it('is not offered while scaling', async () => {
		await mountEditor({ clusterId: 'clu-test' });
		expect(screen.queryByText(/Immediate upgrade and restart/)).toBeNull();
	});

	it('is offered on the version page', async () => {
		await mountEditor({ clusterId: 'clu-test', mode: 'version' });
		expect(screen.getByText(/Immediate upgrade and restart/)).toBeTruthy();
	});
});
