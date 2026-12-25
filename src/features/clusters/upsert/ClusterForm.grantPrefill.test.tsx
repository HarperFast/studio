/**
 * @vitest-environment jsdom
 *
 * The create form with an organization voucher: picking (or defaulting to) a comp with a shape must
 * fill deployment, performance and regions from that shape, not leave the catalogue defaults.
 */
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant, Organization } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { act, useState } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClusterForm } from './ClusterForm';
import { UpsertClusterSchemaType } from './upsertClusterSchema';

vi.mock('@/features/clusters/hooks/useCreateNewCluster', () => ({
	useCreateNewClusterMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
const editCluster = vi.fn();
vi.mock('@/features/organization/queries/getOrganizationQuery', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getOrganizationQueryOptions: (organizationId: string) => ({
		queryKey: ['test-org', organizationId],
		queryFn: async () => ({
			id: organizationId,
			type: 'SELF_SERVICE',
			stripeId: 'cus_1',
			billing: { paymentMethod: { status: 'pass' } },
		}),
	}),
}));
// The create form asks which regions have room for a colocated plan; here every region does.
vi.mock('@/features/clusters/queries/getRegionLocationsQuery', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getRegionLocationsOptions: (params: { organizationId?: string; availableHosts?: boolean; planId?: string } = {}) => ({
		queryKey: [params.organizationId, 'regionLocations', params.availableHosts, params.planId],
		queryFn: async () => REGIONS,
	}),
}));
vi.mock('@/features/clusters/hooks/useUpdateCluster', () => ({
	useEditClusterMutation: () => ({ mutate: editCluster, isPending: false }),
}));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useStaffPermission: () => false,
}));

afterEach(() => {
	cleanup();
	editCluster.mockReset();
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
const SELF_HOSTED = plan('fabric-self-hosted-basic', 10, 'Basic support', 'Self-Hosted');
const PLANS = [TRIAL, HOBBYIST, LEVEL_1, SELF_HOSTED];
const CATALOGUE: Record<string, Record<string, SchemaPlan>> = {
	Colocated: Object.fromEntries([TRIAL, HOBBYIST, LEVEL_1].map((p) => [p.performanceDescription!, p])),
	'Self-Hosted': { [SELF_HOSTED.performanceDescription!]: SELF_HOSTED },
};
const region = (id: string, name: string, latency: string): SchemaRegion =>
	({ id, region: name, latencyDescription: latency, instanceCount: 2 }) as SchemaRegion;
const REGIONS = [region('south-america-1', 'South America', 'narrow'), region('us-1', 'US', 'narrow')];

const comped = (id: string, regionId: string, planId = HOBBYIST.id): ClusterGrant =>
	({
		id,
		organizationId: 'org-1',
		source: 'comped',
		status: 'ACTIVE',
		isActive: true,
		shape: [{ planId, regionId }],
	}) as unknown as ClusterGrant;
const COMPED = comped('cgr-1', 'us-1');
const COMPED_SA = comped('cgr-2', 'south-america-1', LEVEL_1.id);

// What the create page hands the form for an org holding one voucher: the catalogue defaults for
// the pickers (the trial, first region) and the voucher pre-selected — index.tsx:241.
const defaults: UpsertClusterSchemaType = {
	clusterName: 'Test Cluster',
	abbreviatedName: 'test',
	version: '4.6.0',
	deploymentDescription: 'Colocated',
	performanceDescription: TRIAL.performanceDescription!,
	fqdn: '',
	instances: [],
	regionPlans: [{ regionId: 'south-america-1' }],
	grantId: COMPED.id,
} as UpsertClusterSchemaType;

async function mountCreate(
	grants: ClusterGrant[] = [COMPED, COMPED_SA],
	grantId: string = COMPED.id,
	values: Partial<UpsertClusterSchemaType> = {},
) {
	render(
		<TestProvider>
			<ClusterForm
				currentRegions={[]}
				alreadyUsingFree={false}
				defaultValues={{ ...defaults, grantId, ...values }}
				deploymentToPerformanceToPlan={CATALOGUE}
				harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
				mode={undefined}
				organization={{
					id: 'org-1',
					type: 'SELF_SERVICE',
					unboundGrants: grants,
				} as unknown as Organization}
				organizationId="org-1"
				organizationRegions={[]}
				canUseCustomRegions={false}
				canDefineCustomRegions={false}
				lockedOrganizationRegionIds={[]}
				partialUpgrade={null}
				planTypes={PLANS}
				regionLocationsColocated={REGIONS}
				regionLocationsDedicated={[]}
				setSavedClusterState={() => {}}
				startOffOnBilling={false}
			/>
		</TestProvider>,
	);
	await act(() => null);
	await act(() => null);
}

/** The trigger inside the form item whose label matches, as ClusterDetails.test does. */
function selectFor(labelText: RegExp): HTMLElement {
	const label = screen.getAllByText(labelText).find((node) => node.closest('[data-slot="form-item"]'));
	const trigger = label?.closest('[data-slot="form-item"]')?.querySelector('[data-slot="select-trigger"]');
	if (!trigger) { throw new Error(`no select found for label ${String(labelText)}`); }
	return trigger as HTMLElement;
}

function regionRows(): string[] {
	return [...document.querySelectorAll('[data-slot="form-item"]')]
		.filter((item) => (item.querySelector('[data-slot="form-label"]')?.textContent?.trim() ?? '').startsWith('Region'))
		.map((item) => item.querySelector('[data-slot="select-trigger"]')?.textContent?.trim() ?? '');
}

function latencyTrigger(): HTMLElement {
	const label = screen.getAllByText(/Latency, Distribution/)[0];
	return label.parentElement!.querySelector('[data-slot="select-trigger"]') as HTMLElement;
}

/** What the form would submit: Radix mirrors the value into a hidden native select. */
function nativeValue(name: string): string {
	return (document.querySelector(`select[name="${name}"]`) as HTMLSelectElement | null)?.value ?? '';
}

describe('ClusterForm — a shaped voucher fills the pickers', () => {
	it('shows the voucher plan and region, not the catalogue defaults', async () => {
		await mountCreate();
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/Performance/).textContent).not.toContain('30-day trial');
		expect(selectFor(/^Region/).textContent).toContain('US');
		expect(selectFor(/^Region/).textContent).not.toContain('South America');
	});

	it('follows a switch to another grant, and unlocks on None keeping the last shape', async () => {
		await mountCreate();
		await pick('Available grants', /cgr-2/);
		expect(nativeValue('performanceDescription')).toBe(LEVEL_1.performanceDescription);
		expect(selectFor(/^Region/).textContent).toContain('South America');

		await pick('Available grants', /cgr-1/);
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/^Region/).textContent).toContain('US');

		await pick('Available grants', /^Don't use a grant$/);
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/Performance/).getAttribute('data-disabled')).toBeNull();
	});
});

describe('ClusterForm — a self-hosted comp names how many instances it covers', () => {
	const selfHostedComp = (id: string, rows: number): ClusterGrant =>
		({
			...comped(id, 'us-1'),
			shape: Array.from({ length: rows }, () => ({ planId: SELF_HOSTED.id, regionId: null })),
		}) as unknown as ClusterGrant;
	const instanceRows = () => screen.getAllByText('Operations API Port').length;

	// central-manager matches the claim pair for pair, so one host name against a two-instance comp is refused.
	it('gives the form one editable row per covered instance, and no way to add or remove one', async () => {
		await mountCreate([selfHostedComp('cgr-sh', 2), COMPED], 'cgr-sh');
		expect(nativeValue('deploymentDescription')).toBe('Self-Hosted');
		expect(instanceRows()).toBe(2);
		expect(screen.queryByRole('button', { name: /Add Instance/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
		expect(screen.getByText(/The grant chosen above sets the number of instances/)).toBeTruthy();
	});

	it('hands the rows back once no grant is chosen', async () => {
		await mountCreate([selfHostedComp('cgr-sh', 2), COMPED], 'cgr-sh');
		await pick('Available grants', /^Don't use a grant$/);
		expect(instanceRows()).toBe(2);
		expect(screen.getByRole('button', { name: /Add Instance/ })).toBeTruthy();
		expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
	});
});

describe('ClusterForm — two vouchers on the same plan, different regions (the rig case)', () => {
	it('switching only moves the region', async () => {
		const SA = comped('cgr-sa', 'south-america-1');
		const US = comped('cgr-us', 'us-1');
		render(
			<TestProvider>
				<ClusterForm
					currentRegions={[]}
					alreadyUsingFree={false}
					defaultValues={{ ...defaults, grantId: SA.id }}
					deploymentToPerformanceToPlan={CATALOGUE}
					harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
					mode={undefined}
					organization={{ id: 'org-1', type: 'SELF_SERVICE', unboundGrants: [SA, US] } as unknown as Organization}
					organizationId="org-1"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={PLANS}
					regionLocationsColocated={REGIONS}
					regionLocationsDedicated={[]}
					setSavedClusterState={() => {}}
					startOffOnBilling={false}
				/>
			</TestProvider>,
		);
		await act(() => null);
		await act(() => null);
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/^Region/).textContent).toContain('South America');
		await pick('Available grants', /cgr-us/);
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/^Region/).textContent).toContain('US');
		expect(selectFor(/^Region/).textContent).not.toContain('South America');
		await pick('Available grants', /cgr-sa/);
		expect(selectFor(/^Region/).textContent).toContain('South America');
	});
});

describe('ClusterForm — from a two-region dedicated voucher to a one-region hosted one (seen on the rig)', () => {
	it('drops to the one region the new shape names', async () => {
		const DEDICATED_HIGH = plan('fabric-block-dedicated-2', 1500, 'High (100K read/min)', 'Dedicated');
		const DEDICATED_REGIONS = [region('europe-d', 'Europe', 'narrow'), region('canada-d', 'Canada', 'narrow')];
		const TWO = {
			...comped('cgr-two', 'europe-d', DEDICATED_HIGH.id),
			shape: [{ planId: DEDICATED_HIGH.id, regionId: 'europe-d' }, { planId: DEDICATED_HIGH.id, regionId: 'canada-d' }],
		} as ClusterGrant;
		const ONE = comped('cgr-one', 'us-1');
		render(
			<TestProvider>
				<ClusterForm
					currentRegions={[]}
					alreadyUsingFree={false}
					defaultValues={{
						...defaults,
						deploymentDescription: 'Dedicated',
						performanceDescription: DEDICATED_HIGH.performanceDescription!,
						regionPlans: [
							{ regionId: 'europe-d' },
							{ regionId: 'canada-d' },
						],
						grantId: TWO.id,
					}}
					deploymentToPerformanceToPlan={{
						...CATALOGUE,
						Dedicated: { [DEDICATED_HIGH.performanceDescription!]: DEDICATED_HIGH },
					}}
					harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
					mode={undefined}
					organization={{ id: 'org-1', type: 'SELF_SERVICE', unboundGrants: [TWO, ONE] } as unknown as Organization}
					organizationId="org-1"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={[...PLANS, DEDICATED_HIGH]}
					regionLocationsColocated={REGIONS}
					regionLocationsDedicated={DEDICATED_REGIONS}
					setSavedClusterState={() => {}}
					startOffOnBilling={false}
				/>
			</TestProvider>,
		);
		await act(() => null);
		await act(() => null);
		expect(nativeValue('deploymentDescription')).toBe('Dedicated');
		expect(regionRows()).toHaveLength(2);

		await pick('Available grants', /cgr-one/);
		expect(nativeValue('deploymentDescription')).toBe('Colocated');
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(regionRows()).toEqual(['US']);
		expect(latencyTrigger().textContent).toContain('narrow');
	});
});

async function pick(labelText: string, option: RegExp) {
	fireEvent.keyDown(selectFor(new RegExp(labelText)), { key: 'ArrowDown' });
	await act(() => null);
	fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' });
	await act(() => null);
	await act(() => null);
}

describe('ClusterForm — the price summary when editing a cluster on a grant', () => {
	const trial = { id: 'cgr-t', source: 'trial', status: 'ACTIVE', isActive: true } as unknown as ClusterGrant;

	async function mountEdit(currentGrant: ClusterGrant | null, plan = TRIAL) {
		render(
			<TestProvider>
				<ClusterForm
					currentRegions={[]}
					alreadyUsingFree={false}
					clusterId="clu-1"
					currentPlanId={plan.id}
					currentGrant={currentGrant}
					defaultValues={{
						...defaults,
						performanceDescription: plan.performanceDescription!,
						grantId: undefined,
					} as UpsertClusterSchemaType}
					deploymentToPerformanceToPlan={CATALOGUE}
					harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
					mode={undefined}
					organization={{ id: 'org-1', type: 'SELF_SERVICE' } as unknown as Organization}
					organizationId="org-1"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={PLANS}
					regionLocationsColocated={REGIONS}
					regionLocationsDedicated={[]}
					setSavedClusterState={() => {}}
					startOffOnBilling={false}
				/>
			</TestProvider>,
		);
		await act(() => null);
		await act(() => null);
	}

	const summary = () => screen.getByRole('complementary', { name: 'Price summary' }).textContent ?? '';

	it('names the trial the cluster runs on instead of calling it free', async () => {
		await mountEdit(trial);
		expect(summary()).toContain('Trial');
		expect(summary()).not.toContain('Free');
	});

	it('shows the price of a priced plan even on a comped cluster', async () => {
		const comp = { id: 'cgr-c', source: 'comped', status: 'ACTIVE', isActive: true } as unknown as ClusterGrant;
		await mountEdit(comp, HOBBYIST);
		expect(summary()).not.toContain('Complimentary');
	});

	it('still says free for a free plan with no grant behind it', async () => {
		await mountEdit(null);
		expect(summary()).toContain('Free');
	});
});

describe('ClusterForm — a trial voucher’s allow-lists narrow the pickers', () => {
	// central-manager refuses a claim outside the lists, so the form does not offer one.
	const scopedTrial = {
		id: 'cgr-trial',
		organizationId: 'org-1',
		source: 'trial',
		status: 'ACTIVE',
		isActive: true,
		allowedPlanIds: [HOBBYIST.id],
		allowedRegionIds: ['us-1'],
	} as unknown as ClusterGrant;

	it('moves onto the one allowed plan and region', async () => {
		await mountCreate([scopedTrial], scopedTrial.id);
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/^Region/).textContent).toContain('US');
		expect(selectFor(/^Region/).textContent).not.toContain('South America');
	});

	it('refuses a region outside the list that was chosen before the voucher', async () => {
		// Only a lone row is moved onto an allowed region; a second one keeps what was picked.
		await mountCreate([scopedTrial], '', {
			performanceDescription: HOBBYIST.performanceDescription!,
			regionPlans: [{ regionId: 'us-1' }, { regionId: 'south-america-1' }],
		});
		expect(screen.queryByText('This region is not covered by the selected voucher.')).toBeNull();

		await pick('Available grants', /cgr-trial/);

		expect(regionRows()).toEqual(['US', 'South America']);
		expect(screen.getAllByText('This region is not covered by the selected voucher.')).toHaveLength(1);
	});

	it('keeps the regions outside the list unpickable', async () => {
		await mountCreate([scopedTrial], scopedTrial.id);
		fireEvent.keyDown(selectFor(/^Region/), { key: 'ArrowDown' });
		await act(() => null);
		const byName = Object.fromEntries(
			screen.getAllByRole('option').map((o) => [o.textContent?.trim(), o.getAttribute('aria-disabled') === 'true']),
		);
		expect(byName).toMatchObject({ US: false, 'South America': true });
	});

	it('keeps the tiers outside the list visible but unpickable, and says why', async () => {
		await mountCreate([scopedTrial], scopedTrial.id);
		fireEvent.keyDown(selectFor(/Performance/), { key: 'ArrowDown' });
		await act(() => null);
		const blocked = screen.getAllByRole('option').filter((o) => o.getAttribute('aria-disabled') === 'true');
		expect(blocked.map((o) => o.textContent)).toEqual([
			expect.stringMatching(/^30-day trial.*Not covered by the grant chosen above/),
			expect.stringMatching(/^Medium.*Not covered by the grant chosen above/),
		]);
	});
});

describe('ClusterForm — editing a comped cluster', () => {
	const comp = (regionId: string) =>
		({
			id: 'cgr-c',
			source: 'comped',
			status: 'ACTIVE',
			isActive: true,
			shape: [{ planId: HOBBYIST.id, regionId }],
		}) as unknown as ClusterGrant;

	async function mountCompEdit(
		grant: ClusterGrant,
		values: Partial<UpsertClusterSchemaType> = {},
		props: Partial<Parameters<typeof ClusterForm>[0]> = {},
	) {
		render(
			<TestProvider>
				<ClusterForm
					currentRegions={[]}
					alreadyUsingFree={false}
					clusterId="clu-1"
					currentPlanId={HOBBYIST.id}
					currentGrant={grant}
					defaultValues={{
						...defaults,
						performanceDescription: HOBBYIST.performanceDescription!,
						grantId: undefined,
						...values,
					} as UpsertClusterSchemaType}
					deploymentToPerformanceToPlan={CATALOGUE}
					harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
					mode={undefined}
					organization={{ id: 'org-1', type: 'SELF_SERVICE' } as unknown as Organization}
					organizationId="org-1"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={PLANS}
					regionLocationsColocated={REGIONS}
					regionLocationsDedicated={[]}
					setSavedClusterState={() => {}}
					startOffOnBilling={false}
					{...props}
				/>
			</TestProvider>,
		);
		await act(() => null);
		await act(() => null);
	}
	const summary = () => screen.getByRole('complementary', { name: 'Price summary' }).textContent ?? '';

	// The form opens on the comp's own plan and region (South America), so the request still matches
	// the shape: central-manager waives the card, and so does the form.
	it('needs no card while the edit keeps exactly what the comp covers', async () => {
		await mountCompEdit(comp('south-america-1'));
		expect(summary()).toContain('Complimentary');
		expect(screen.getByRole('button', { name: /Edit Cluster/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Confirm Payment Details/ })).toBeNull();
	});

	// central-manager counts one pair per instance, so a comp for one self-hosted instance does not
	// stretch to two.
	it('counts self-hosted instances against the comp, one pair each', async () => {
		const selfHostedComp = {
			...comp('us-1'),
			shape: [{ planId: SELF_HOSTED.id, regionId: null }],
		} as unknown as ClusterGrant;
		const instance = (fqdn: string) => ({ fqdn, port: 9925, secure: 'true' });
		const selfHosted = {
			deploymentDescription: 'Self-Hosted',
			performanceDescription: SELF_HOSTED.performanceDescription!,
			regionPlans: [],
		} as Partial<UpsertClusterSchemaType>;
		await mountCompEdit(selfHostedComp, { ...selfHosted, instances: [instance('a.example')] } as never);
		expect(screen.getByRole('button', { name: /Edit Cluster/ })).toBeTruthy();
		cleanup();
		await mountCompEdit(selfHostedComp, {
			...selfHosted,
			instances: [instance('a.example'), instance('b.example')],
		} as never);
		expect(screen.getByRole('button', { name: /Confirm Payment Details/ })).toBeTruthy();
	});

	it('asks for payment once the request leaves the shape', async () => {
		await mountCompEdit(comp('us-1'));
		expect(summary()).toContain('$20.00');
		expect(summary()).not.toContain('Complimentary');
		expect(screen.getByRole('button', { name: /Confirm Payment Details/ })).toBeTruthy();
	});

	describe('keeping the plan when the comp ends', () => {
		const endsAt = '2027-03-15T12:00:00.000Z';
		const ending = (continueAsPaid: ClusterGrant['continueAsPaid']) =>
			({ ...comp('south-america-1'), endsAt, continueAsPaid }) as ClusterGrant;

		const keepRequested = { keepPlanRequested: true };

		it('prices the same plan from the comp’s end and takes it through the billing step', async () => {
			await mountCompEdit(ending(null), {}, keepRequested);
			expect(summary()).toContain('$20.00');
			expect(summary()).toContain('Nothing is charged before then');
			const next = screen.getByRole('button', { name: /Confirm Payment Details/ }) as HTMLButtonElement;
			expect(next.disabled).toBe(false);

			await act(async () => fireEvent.click(next));
			const keep = await screen.findByRole('button', { name: /Keep this plan/ });
			await act(async () => fireEvent.click(keep));
			expect(editCluster).toHaveBeenCalledTimes(1);
			expect(editCluster.mock.calls[0][0]).toEqual({
				id: 'clu-1',
				regionPlans: [{ planId: HOBBYIST.id, regionId: 'south-america-1' }],
				continueAsPaid: true,
			});
		});

		it('opens the cluster, not the scaling page, once the paid plan is scheduled', async () => {
			await mountCompEdit(ending(null), {}, keepRequested);
			await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Details/ })));
			await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Keep this plan/ })));
			await act(async () => editCluster.mock.calls[0][1].onSuccess({ id: 'clu-1' }));
			expect(window.location.hash).toBe('#/org-1/clu-1');
		});

		it('says the paid plan has started when central manager converted it at once', async () => {
			const success = vi.spyOn(toast, 'success');
			await mountCompEdit(ending(null), {}, keepRequested);
			await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Details/ })));
			await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Keep this plan/ })));
			await act(async () =>
				editCluster.mock.calls[0][1].onSuccess({
					id: 'clu-1',
					continueAsPaid: { requestedAt: endsAt, startsAt: endsAt, converted: true },
				})
			);
			expect(success).toHaveBeenCalledWith('Paid plan started', expect.anything());
		});

		it('says when the paid plan starts once it is scheduled', async () => {
			await mountCompEdit(ending({ requestedAt: '2027-03-01T00:00:00.000Z' }));
			expect(summary()).toContain('Complimentary');
			expect(summary()).toMatch(/Paid plan starts March 1[45]/);
			expect((screen.getByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement).disabled).toBe(true);
		});

		it('offers keeping the plan on the page, and only sends it once asked', async () => {
			await mountCompEdit(ending(null));
			expect(summary()).toContain('Complimentary');
			expect((screen.getByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement).disabled).toBe(true);

			await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Keep this plan' })));
			expect(summary()).toContain('$20.00');
			expect((screen.getByRole('button', { name: /Confirm Payment Details/ }) as HTMLButtonElement).disabled).toBe(
				false,
			);
		});

		it('keeps a self-hosted host name change a covered edit', async () => {
			const selfHostedComp = {
				...ending(null),
				shape: [{ planId: SELF_HOSTED.id, regionId: null }],
			} as unknown as ClusterGrant;
			await mountCompEdit(selfHostedComp, {
				deploymentDescription: 'Self-Hosted',
				performanceDescription: SELF_HOSTED.performanceDescription!,
				regionPlans: [],
				instances: [{ fqdn: 'a.example', port: 9925, secure: 'true' }],
			} as never, { currentPlanId: SELF_HOSTED.id });
			await act(async () => fireEvent.change(screen.getByLabelText('Host Name'), { target: { value: 'b.example' } }));
			const submit = await screen.findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
			await waitFor(() => expect(submit.disabled).toBe(false));
			await act(async () => fireEvent.click(submit));

			await waitFor(() => expect(editCluster).toHaveBeenCalledTimes(1));
			expect(editCluster.mock.calls[0][0]).not.toHaveProperty('continueAsPaid');
			await act(async () => editCluster.mock.calls[0][1].onSuccess({ id: 'clu-1' }));
			expect(window.location.hash).toBe('#/org-1/clu-1/instances');
		});

		it.each(['Self-Hosted', 'On your servers'])(
			'drops the request to keep the plan once a self-hosted instance changes, labelled %s',
			async (label) => {
				const selfHostedComp = {
					...ending(null),
					shape: [{ planId: SELF_HOSTED.id, regionId: null }],
				} as unknown as ClusterGrant;
				const current = [{ fqdn: 'a.example', port: 9925, secure: 'true' }];
				await mountCompEdit(selfHostedComp, {
					deploymentDescription: label,
					performanceDescription: SELF_HOSTED.performanceDescription!,
					regionPlans: [],
					instances: current,
				} as never, {
					...keepRequested,
					currentPlanId: SELF_HOSTED.id,
					currentInstances: current as never,
					deploymentToPerformanceToPlan: {
						Colocated: CATALOGUE.Colocated,
						[label]: { [SELF_HOSTED.performanceDescription!]: { ...SELF_HOSTED, deploymentDescription: label } },
					},
				});
				await act(async () => fireEvent.change(screen.getByLabelText('Host Name'), { target: { value: 'b.example' } }));
				const submit = await screen.findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
				await waitFor(() => expect(submit.disabled).toBe(false));
				expect(screen.queryByRole('button', { name: 'Keep this plan' })).toBeNull();
				await act(async () => fireEvent.click(submit));

				await waitFor(() => expect(editCluster).toHaveBeenCalledTimes(1));
				expect(editCluster.mock.calls[0][0]).not.toHaveProperty('continueAsPaid');
			},
		);

		// An older central manager, or one with the feature off, sends no key and would refuse the request.
		it('offers nothing new without central manager’s continueAsPaid', async () => {
			await mountCompEdit({ ...comp('south-america-1'), endsAt } as ClusterGrant);
			expect(summary()).toContain('Complimentary');
			expect((screen.getByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement).disabled).toBe(true);
		});
	});
});

describe('ClusterForm — editing a cluster off its plan', () => {
	async function mountEdit(overrides: Partial<Parameters<typeof ClusterForm>[0]>) {
		render(
			<TestProvider>
				<ClusterForm
					currentRegions={[]}
					alreadyUsingFree={false}
					clusterId="clu-1"
					currentPlanId={HOBBYIST.id}
					currentGrant={null}
					defaultValues={{
						...defaults,
						performanceDescription: HOBBYIST.performanceDescription!,
						grantId: undefined,
					} as UpsertClusterSchemaType}
					deploymentToPerformanceToPlan={CATALOGUE}
					harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
					mode={undefined}
					organization={{ id: 'org-1', type: 'SELF_SERVICE' } as unknown as Organization}
					organizationId="org-1"
					organizationRegions={[]}
					canUseCustomRegions={false}
					canDefineCustomRegions={false}
					lockedOrganizationRegionIds={[]}
					partialUpgrade={null}
					planTypes={PLANS}
					regionLocationsColocated={REGIONS}
					regionLocationsDedicated={[]}
					setSavedClusterState={() => {}}
					startOffOnBilling={false}
					{...overrides}
				/>
			</TestProvider>,
		);
		await act(() => null);
		await act(() => null);
	}
	const next = () => screen.getByRole('button', { name: /Confirm Payment Details/ }) as HTMLButtonElement;

	it('lets the customer pay for the plan it was on', async () => {
		await mountEdit({ planEnded: true });
		expect(next().disabled).toBe(false);
	});

	it('still waits for a change on a live cluster', async () => {
		await mountEdit({ planEnded: false });
		expect(next().disabled).toBe(true);
		expect(screen.queryByText(/no longer offered/)).toBeNull();
	});

	// central-manager refuses the move, but only after the billing step; a restored draft can carry one.
	it('refuses to submit another deployment than the cluster runs', async () => {
		await mountEdit({
			currentDeployment: { deploymentType: 'dedicated', deploymentDescription: 'Dedicated' },
			planEnded: true,
		});
		expect(await screen.findByText("This cluster runs Dedicated, and can't move to another deployment.")).toBeTruthy();
		expect(next().disabled).toBe(true);
	});

	it('accepts another label of the deployment type the cluster runs', async () => {
		await mountEdit({
			currentDeployment: { deploymentType: 'colocated', deploymentDescription: 'Shared' },
			planEnded: true,
		});
		expect(screen.queryByText(/can't move to another deployment/)).toBeNull();
		expect(next().disabled).toBe(false);
	});

	it('says the plan the cluster runs is no longer offered', async () => {
		await mountEdit({ currentPlanId: 'fabric-block-level-0' });
		expect(screen.getByRole('status').textContent).toBe(
			"This cluster's plan is no longer offered. Saving moves it onto the plan chosen below.",
		);
	});
});

describe('ClusterForm — picking a pending comp on the scaling page', () => {
	const offer = {
		id: 'cgr-offer',
		shape: [{ planId: HOBBYIST.id, regionId: 'us-1' }],
		endsAt: null,
	};
	const twoRegions = {
		...offer,
		shape: [{ planId: HOBBYIST.id, regionId: 'us-1' }, { planId: HOBBYIST.id, regionId: 'south-america-1' }],
	};
	const comped = {
		id: 'cgr-c',
		source: 'comped',
		status: 'ACTIVE',
		isActive: true,
		shape: [{ planId: LEVEL_1.id, regionId: 'us-1' }],
	} as unknown as ClusterGrant;

	const scaling = (grantOffer: typeof offer | null) => (
		<ClusterForm
			currentRegions={[]}
			alreadyUsingFree={false}
			clusterId="clu-1"
			currentPlanId={LEVEL_1.id}
			currentGrant={comped}
			grantOffer={grantOffer}
			defaultValues={{
				...defaults,
				performanceDescription: LEVEL_1.performanceDescription!,
				regionPlans: [{ regionId: 'us-1' }],
				grantId: undefined,
			} as UpsertClusterSchemaType}
			deploymentToPerformanceToPlan={CATALOGUE}
			harperVersions={{ value: [{ name: 'current', version: '4.6.0' }] } as never}
			mode={undefined}
			organization={{ id: 'org-1', type: 'SELF_SERVICE' } as unknown as Organization}
			organizationId="org-1"
			organizationRegions={[]}
			canUseCustomRegions={false}
			canDefineCustomRegions={false}
			lockedOrganizationRegionIds={[]}
			partialUpgrade={null}
			planTypes={PLANS}
			regionLocationsColocated={REGIONS}
			regionLocationsDedicated={[]}
			setSavedClusterState={() => {}}
			startOffOnBilling={false}
		/>
	);

	async function mountScaling(grantOffer: typeof offer | null) {
		render(<TestProvider>{scaling(grantOffer)}</TestProvider>);
		await act(() => null);
		await act(() => null);
	}

	async function save() {
		const submit = await screen.findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		await act(async () => fireEvent.click(submit));
		await waitFor(() => expect(editCluster).toHaveBeenCalledTimes(1));
		return editCluster.mock.calls[0][0];
	}

	it('lists it under Available grants; picking it scales to exactly its shape with its id, skipping billing', async () => {
		await mountScaling(offer);
		await pick('Available grants', /cgr-offer/);
		expect(nativeValue('performanceDescription')).toBe(HOBBYIST.performanceDescription);
		expect(selectFor(/Performance/).getAttribute('data-disabled')).not.toBeNull();
		expect(await save()).toEqual({
			id: 'clu-1',
			regionPlans: [{ planId: HOBBYIST.id, regionId: 'us-1' }],
			grantId: 'cgr-offer',
		});
		expect(screen.queryByText('Cluster Billing')).toBeNull();
	});

	it('takes a comp that adds a region, sending both', async () => {
		await mountScaling(twoRegions);
		await pick('Available grants', /cgr-offer/);
		expect((await save()).regionPlans).toEqual([
			{ planId: HOBBYIST.id, regionId: 'us-1' },
			{ planId: HOBBYIST.id, regionId: 'south-america-1' },
		]);
	});

	it('with None picked, the same plans are an uncovered change that goes through billing', async () => {
		await mountScaling(offer);
		await pick('Available grants', /cgr-offer/);
		await pick('Available grants', /^Don't use a grant$/);
		expect(screen.getByRole('button', { name: /Confirm Payment Details/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Edit Cluster/ })).toBeNull();
	});

	it('drops a picked comp that staff withdrew meanwhile, so the change goes through billing', async () => {
		let withdraw = () => {};
		function Scaling() {
			const [grantOffer, setGrantOffer] = useState<typeof offer | null>(offer);
			withdraw = () => setGrantOffer(null);
			return scaling(grantOffer);
		}
		render(
			<TestProvider>
				<Scaling />
			</TestProvider>,
		);
		await act(() => null);
		await act(() => null);
		const info = vi.spyOn(toast, 'info');
		await pick('Available grants', /cgr-offer/);
		await act(async () => withdraw());
		await waitFor(() => expect(screen.getByRole('button', { name: /Confirm Payment Details/ })).toBeTruthy());
		expect(info).toHaveBeenCalledWith(expect.stringMatching(/pending comp was withdrawn or replaced/));
	});

	it("refuses to save a pending comp whose plan the form can't show, rather than send it unseen", async () => {
		await mountScaling({ ...offer, shape: [{ planId: 'fabric-block-unknown', regionId: 'us-1' }] });
		await pick('Available grants', /cgr-offer/);
		const submit = await screen.findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
		await waitFor(() => expect(submit.disabled).toBe(false));
		await act(async () => fireEvent.click(submit));
		await waitFor(() => expect(screen.getByText(/comp's plan can't be shown here/)).toBeTruthy());
		expect(editCluster).not.toHaveBeenCalled();
	});

	it('shows no picker without a pending comp', async () => {
		await mountScaling(null);
		expect(screen.queryByLabelText('Available grants')).toBeNull();
	});
});
