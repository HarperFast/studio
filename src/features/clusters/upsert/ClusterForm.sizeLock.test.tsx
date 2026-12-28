/**
 * @vitest-environment jsdom
 *
 * The capacity editor while the cluster's scheduled scale-up holds its size: capacity controls are read-only and one
 * line says why, a save that leaves the size alone still goes, and the control plane's own refusal reads the same.
 */
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant, Organization, RegionPlan } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { act, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { put } = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock('@tanstack/react-router', () => {
	const router = { invalidate: vi.fn() };
	const navigate = vi.fn();
	return {
		Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
			<a href={to} className={className}>{children}</a>
		),
		useNavigate: () => navigate,
		useRouter: () => router,
	};
});
vi.mock('@/config/apiClient', () => ({ apiClient: { get: vi.fn(async () => ({ data: [] })), put, post: vi.fn() } }));
vi.mock('@/features/organization/queries/getOrganizationQuery', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getOrganizationQueryOptions: (organizationId: string) => ({
		queryKey: ['test-org', organizationId],
		queryFn: async () => ({ id: organizationId, type: 'SELF_SERVICE', billing: { paymentMethod: { status: 'pass' } } }),
	}),
}));
vi.mock('@/features/clusters/queries/getRegionLocationsQuery', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getRegionLocationsOptions: (params: { organizationId?: string; availableHosts?: boolean; planId?: string } = {}) => ({
		queryKey: [params.organizationId, 'regionLocations', params.availableHosts, params.planId],
		queryFn: async () => REGIONS,
	}),
}));
vi.mock('sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn(() => 'saving'), dismiss: vi.fn() },
}));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useStaffPermission: () => false,
}));

import { SIZE_LOCK_TEXT, SizeLock } from '@/features/cluster/scheduledScaling/scheduleText';
import { nextObservationStamp } from '@/lib/restart/restartTracker';
import { toast } from 'sonner';
import { ClusterForm } from './ClusterForm';
import { UpsertClusterSchemaType } from './upsertClusterSchema';

const plan = (id: string, priceUsd: number, performance: string): SchemaPlan =>
	({
		id,
		priceUsd,
		planLevel: 0,
		performanceDescription: performance,
		deploymentDescription: 'Colocated',
		deploymentType: 'colocated',
	}) as SchemaPlan;
const TRIAL = plan('fabric-block-trial', 0, '30-day trial (1K read/min)');
const HOBBYIST = plan('fabric-block-hobbyist', 20, 'Hobbyist (1K read/min)');
const PLANS = [TRIAL, HOBBYIST];
const CATALOGUE = { Colocated: Object.fromEntries(PLANS.map((p) => [p.performanceDescription!, p])) };
const region = (id: string, name: string): SchemaRegion =>
	({ id, region: name, latencyDescription: 'narrow', instanceCount: 2 }) as SchemaRegion;
const REGIONS = [region('south-america-1', 'South America'), region('us-1', 'US')];
const RUNS_NOW: RegionPlan[] = [{ planId: HOBBYIST.id, regionId: 'south-america-1', region: 'South America' }];
/** A cluster on the trial, while the editor holds the paid plan, as a saved draft or an upgrade link opens it. */
const ON_TRIAL = {
	currentPlanId: TRIAL.id,
	currentPlans: [{ planId: TRIAL.id, regionId: 'south-america-1' }],
};

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.mocked(toast.error).mockReset();
	put.mockReset();
});

async function mountEditor({
	locked,
	lock = 'scale-up',
	values = {},
	currentPlanId = HOBBYIST.id,
	currentPlans = RUNS_NOW,
	...props
}: {
	locked: boolean;
	lock?: SizeLock;
	values?: Partial<UpsertClusterSchemaType>;
	currentPlanId?: string;
	currentPlans?: RegionPlan[];
} & Partial<Parameters<typeof ClusterForm>[0]>) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	let answeredAt = nextObservationStamp();
	const editor = (held: boolean) => (
		<QueryClientProvider client={queryClient}>
			<ClusterForm
				currentRegions={[{ key: 'South America', name: 'South America' }]}
				alreadyUsingFree={false}
				clusterId="clu-1"
				currentPlanId={currentPlanId}
				defaultValues={{
					clusterName: 'Shop',
					abbreviatedName: 'shop',
					version: '4.6.0',
					deploymentDescription: 'Colocated',
					performanceDescription: HOBBYIST.performanceDescription!,
					fqdn: '',
					instances: [],
					regionPlans: [{ regionId: 'south-america-1' }],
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
				sizeLock={{ held: held ? lock : null, answeredAt, currentPlans }}
				{...props}
			/>
		</QueryClientProvider>
	);
	const { rerender } = render(editor(locked));
	await act(() => null);
	await act(() => null);
	/** The schedule read answered a request made `asked` (now, by default): it shows, or doesn't, an unfinished one. */
	return async (held: boolean, asked = nextObservationStamp()) => {
		answeredAt = asked;
		rerender(editor(held));
		await act(() => null);
	};
}

/** The select trigger inside the form item whose label matches. */
function selectFor(labelText: RegExp): HTMLButtonElement {
	const label = screen.getAllByText(labelText).find((node) => node.closest('[data-slot="form-item"]'));
	const trigger = label?.closest('[data-slot="form-item"]')?.querySelector('[data-slot="select-trigger"]');
	if (!trigger) { throw new Error(`no select found for label ${String(labelText)}`); }
	return trigger as HTMLButtonElement;
}

async function pick(labelText: RegExp, option: RegExp) {
	fireEvent.keyDown(selectFor(labelText), { key: 'ArrowDown' });
	await act(() => null);
	fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' });
	await act(() => null);
	await act(() => null);
}

const lockLine = (lock: SizeLock = 'scale-up') =>
	screen.queryByText((_text, node) => node?.textContent === `${SIZE_LOCK_TEXT[lock]} View schedule`);

function refusedForSchedule() {
	const config = { headers: new AxiosHeaders() };
	return new AxiosError('refused', 'ERR_BAD_REQUEST', config, undefined, {
		status: 409,
		statusText: '',
		headers: {},
		config,
		data: { code: 'scale-schedule-active', title: 'The cluster has an active scaling schedule.' },
	});
}

describe('ClusterForm — a scheduled scale-up holds the size', () => {
	it('makes deployment, plan and regions read-only, says why beside the save, and offers nothing to save', async () => {
		await mountEditor({ locked: true });
		expect(selectFor(/Harper Deployment/).disabled).toBe(true);
		expect(selectFor(/Performance & Usage/).disabled).toBe(true);
		expect(selectFor(/^Region/).disabled).toBe(true);
		expect(screen.queryByRole('button', { name: /Add Additional Region/ })).toBeNull();
		expect(screen.queryByText(/Your region stays as it is while you change plans/)).toBeNull();
		expect(lockLine()).toBeTruthy();
		expect(screen.getByRole('link', { name: 'View schedule' }).getAttribute('href')).toContain(
			'/org-1/clu-1/scheduled-scaling',
		);
		expect((screen.getByRole('button', { name: /Confirm Payment Details|Edit Cluster/ }) as HTMLButtonElement).disabled)
			.toBe(true);
	});

	it('says to change or remove the scale-down once the scale-up is in place', async () => {
		await mountEditor({ locked: true, lock: 'scale-down' });
		expect(lockLine('scale-down')).toBeTruthy();
		expect(selectFor(/^Region/).disabled).toBe(true);
	});

	it('leaves the editor as it was while nothing holds the size', async () => {
		await mountEditor({ locked: false });
		expect(selectFor(/Performance & Usage/).disabled).toBe(false);
		expect(selectFor(/^Region/).disabled).toBe(false);
		expect(lockLine()).toBeNull();
	});

	it('still saves keeping the plan, which leaves the size as it is', async () => {
		const endingComp = {
			id: 'cgr-c',
			source: 'comped',
			status: 'ACTIVE',
			isActive: true,
			endsAt: '2027-03-15T12:00:00.000Z',
			continueAsPaid: null,
			shape: [{ planId: HOBBYIST.id, regionId: 'south-america-1' }],
		} as unknown as ClusterGrant;
		put.mockResolvedValue({ data: { id: 'clu-1' } });
		await mountEditor({ locked: true, currentGrant: endingComp, keepPlanRequested: true });
		const next = screen.getByRole('button', { name: /Confirm Payment Details/ }) as HTMLButtonElement;
		expect(next.disabled).toBe(false);
		await act(async () => fireEvent.click(next));
		await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Keep this plan/ })));
		await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
		expect(put.mock.calls[0][1]).toEqual({
			regionPlans: [{ planId: HOBBYIST.id, regionId: 'south-america-1' }],
			continueAsPaid: true,
		});
	});

	it('sends no other size, not even from the billing step a saved draft reopens on', async () => {
		await mountEditor({ locked: true, ...ON_TRIAL, startOffOnBilling: true });
		await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Edit Cluster/ })));
		expect(put).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(await screen.findByRole('heading', { name: 'Cluster Configuration' })).toBeTruthy();
		expect(lockLine()).toBeTruthy();
	});

	describe('with a pending comp to pick', () => {
		const offer = (shape: { planId: string; regionId: string }[]) => ({ id: 'cgr-offer', shape, endsAt: null });

		it('still saves a comp that names the size the cluster runs, sending its id with those plans', async () => {
			put.mockResolvedValue({ data: { id: 'clu-1' } });
			await mountEditor({ locked: true, grantOffer: offer([{ planId: HOBBYIST.id, regionId: 'south-america-1' }]) });
			await pick(/Available grants/, /cgr-offer/);
			const save = await screen.findByRole('button', { name: /Edit Cluster/ }) as HTMLButtonElement;
			await waitFor(() => expect(save.disabled).toBe(false));
			await act(async () => fireEvent.click(save));
			await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
			expect(put.mock.calls[0][1]).toEqual({
				regionPlans: [{ planId: HOBBYIST.id, regionId: 'south-america-1' }],
				grantId: 'cgr-offer',
			});
		});

		it('sends nothing for a comp that would add a region, and says why beside the save', async () => {
			await mountEditor({
				locked: true,
				grantOffer: offer([
					{ planId: HOBBYIST.id, regionId: 'south-america-1' },
					{ planId: HOBBYIST.id, regionId: 'us-1' },
				]),
			});
			await pick(/Available grants/, /cgr-offer/);
			expect(
				(screen.getByRole('button', { name: /Edit Cluster|Confirm Payment Details/ }) as HTMLButtonElement).disabled,
			)
				.toBe(true);
			expect(lockLine()).toBeTruthy();
			expect(put).not.toHaveBeenCalled();
		});
	});

	it('explains a save the control plane refused for a schedule it had not shown, keeping what was chosen', async () => {
		put.mockRejectedValue(refusedForSchedule());
		await mountEditor({ locked: false, ...ON_TRIAL });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Details/ })));
		await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Edit Cluster/ })));

		// Back on the details, where the line sits beside the save and the controls it holds.
		expect((await screen.findByRole('alert')).textContent).toBe(`${SIZE_LOCK_TEXT['scale-up']} View schedule`);
		expect(put).toHaveBeenCalledTimes(1);
		expect(screen.queryByText('The cluster has an active scaling schedule.')).toBeNull();
		expect(selectFor(/Performance & Usage/).textContent).toContain('Hobbyist');
		expect(selectFor(/^Region/).disabled).toBe(true);
		expect((screen.getByRole('button', { name: /Confirm Payment Details/ }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('holds a refused size against an answer to a read asked before the refusal', async () => {
		put.mockRejectedValue(refusedForSchedule());
		const readMovesOn = await mountEditor({ locked: false, ...ON_TRIAL });
		const askedBefore = nextObservationStamp();
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Details/ })));
		await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Edit Cluster/ })));
		await screen.findByRole('alert');

		await readMovesOn(false, askedBefore);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(screen.getByRole('alert')).toBeTruthy();
		expect(selectFor(/^Region/).disabled).toBe(true);
	});

	it('lets a read asked after the refusal decide, even one that shows no schedule at all', async () => {
		put.mockRejectedValue(refusedForSchedule());
		const readMovesOn = await mountEditor({ locked: false, ...ON_TRIAL });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Details/ })));
		await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Edit Cluster/ })));
		await screen.findByRole('alert');

		await readMovesOn(false);
		await waitFor(() => expect(lockLine()).toBeNull());
		expect(selectFor(/^Region/).disabled).toBe(false);
	});

	it('lets the read decide once it moves on from the refusal, so a schedule that ends frees the size', async () => {
		put.mockRejectedValue(refusedForSchedule());
		const readMovesOn = await mountEditor({ locked: false, ...ON_TRIAL });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Details/ })));
		await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Edit Cluster/ })));
		await screen.findByRole('alert');

		await readMovesOn(true);
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
		expect(lockLine()).toBeTruthy();
		await readMovesOn(false);
		await waitFor(() => expect(lockLine()).toBeNull());
		expect(selectFor(/^Region/).disabled).toBe(false);
	});
});
