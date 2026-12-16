/**
 * @vitest-environment jsdom
 */
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfferPlanModal } from './OfferPlanModal';

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();
vi.mock('sonner', () => ({
	toast: {
		success: (...a: unknown[]) => toastSuccess(...a),
		error: (...a: unknown[]) => toastError(...a),
		info: (...a: unknown[]) => toastInfo(...a),
	},
}));

const plan = (id: string, planLevel: number, deploymentType = 'COLOCATED', status = 'ACTIVE') => ({
	id,
	planLevel,
	deploymentType,
	status,
});
vi.mock('@/features/admin/plans/queries/getPlans', () => ({
	getPlansQueryOptions: () => ({
		queryKey: ['test-plans'],
		queryFn: async () => [
			plan('fabric-block-level-0', 0),
			plan('fabric-block-hobbyist', 1),
			plan('fabric-block-level-2', 2),
			plan('fabric-block-level-3-retired', 3, 'COLOCATED', 'INACTIVE'),
			plan('fabric-block-dedicated-2', 2, 'DEDICATED'),
		],
		retry: false,
	}),
}));
vi.mock('@/features/admin/regions/queries/getRegions', () => ({
	getRegionsQueryOptions: () => ({
		queryKey: ['test-regions'],
		queryFn: async () => [{ id: 'eu-1', region: 'EU' }, { id: 'us-1', region: 'US' }],
		retry: false,
	}),
}));
let clusterPlans: { regionId: string | null; region: string; planId: string; quantity: number }[] = [
	{ regionId: 'us-1', region: 'US', planId: 'fabric-block-hobbyist', quantity: 1 },
];
let grantOffer: unknown = null;
// Set to hold the dialog's own cluster read open.
let readPending = false;
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({
		queryKey: [clusterId],
		queryFn: () =>
			readPending ? new Promise(() => {}) : Promise.resolve({ id: clusterId, plans: clusterPlans, grantOffer }),
		retry: false,
	}),
	useClusterInfo: (clusterId: string | false) => ({
		data: clusterId ? { id: clusterId, plans: clusterPlans, grantOffer } : undefined,
		isLoading: false,
	}),
}));

const sent = vi.fn();
const withdrawn = vi.fn();
let failure: unknown = null;
type Callbacks = { onSuccess?: (r: unknown) => void; onError?: (e: unknown) => void; onSettled?: () => void };
const settle = (opts: Callbacks | undefined, result: unknown) => {
	if (failure) { opts?.onError?.(failure); }
	else { opts?.onSuccess?.(result); }
	opts?.onSettled?.();
};
vi.mock('@/features/admin/grants/mutations/useGrantOffer', () => ({
	useOfferGrantMutation: () => ({
		mutate: (input: unknown, opts?: Callbacks) => {
			sent(input);
			settle(opts, { id: 'cgr-offer', clusterId: 'clu-a' });
		},
		isPending: false,
	}),
	useWithdrawGrantOfferMutation: () => ({
		mutate: (clusterId: string, opts?: Callbacks) => {
			withdrawn(clusterId);
			settle(opts, { clusterId, withdrawnOfferId: grantOffer ? 'cgr-offer' : null });
		},
		isPending: false,
	}),
}));

afterEach(() => {
	cleanup();
	sent.mockClear();
	withdrawn.mockClear();
	toastSuccess.mockClear();
	toastError.mockClear();
	toastInfo.mockClear();
	failure = null;
	grantOffer = null;
	readPending = false;
	clusterPlans = [{ regionId: 'us-1', region: 'US', planId: 'fabric-block-hobbyist', quantity: 1 }];
});

const END = '2027-06-01T12:00:00.000Z';
function grant(overrides: Partial<AdminClusterGrant> = {}): AdminClusterGrant {
	return {
		id: 'cgr-a',
		organizationId: 'org-1',
		clusterId: 'clu-a',
		source: 'comped',
		status: 'ACTIVE',
		shape: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }],
		startsAt: new Date(Date.now() - 86_400_000).toISOString(),
		endsAt: END,
		expiryPolicy: 'comped',
		currentStage: null,
		...overrides,
	} as AdminClusterGrant;
}

async function mount(g: AdminClusterGrant, reason = 'customer upgraded') {
	const onOpenChange = vi.fn();
	render(
		<TestProvider>
			<OfferPlanModal open onOpenChange={onOpenChange} offering={{ grant: g, reason }} />
		</TestProvider>,
	);
	await act(() => null);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	return onOpenChange;
}

async function pick(label: string, option: string) {
	fireEvent.keyDown(screen.getByLabelText(label), { key: 'ArrowDown' });
	await act(() => null);
	fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${option}\\b`) }));
	await act(() => null);
}
const submit = () => screen.getByRole('button', { name: /^(Create comp|Replace pending comp)$/ });

describe('OfferPlanModal', () => {
	it('starts from what the cluster runs, and creates nothing until that changes', async () => {
		const onOpenChange = await mount(grant());
		expect(screen.getByText('That is what the cluster runs now.')).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		await pick('Plan 1', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(sent).toHaveBeenCalledWith({
			clusterId: 'clu-a',
			replaceGrantId: 'cgr-a',
			shape: [{ planId: 'fabric-block-level-2', regionId: 'us-1' }],
			endsAt: END,
			reason: 'customer upgraded',
		});
		expect(toastSuccess).toHaveBeenCalledWith('Comp created', expect.anything());
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('waits for a cluster read of its own, since a cached one can miss a region', async () => {
		readPending = true;
		await mount(grant());
		expect(screen.queryByLabelText('Region 1')).toBeNull();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
	});

	it('adds a region', async () => {
		await mount(grant());
		fireEvent.click(screen.getByRole('button', { name: /Add region/ }));
		await act(() => null);
		await pick('Region 2', 'eu-1');
		fireEvent.click(submit());
		expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({
			shape: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }, {
				planId: 'fabric-block-hobbyist',
				regionId: 'eu-1',
			}],
		}));
	});

	it("can't create a comp with no regions or with a row missing its region", async () => {
		await mount(grant());
		fireEvent.click(screen.getByRole('button', { name: /Add region/ }));
		await act(() => null);
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: 'Remove row 2' }));
		fireEvent.click(screen.getByRole('button', { name: 'Remove row 1' }));
		await act(() => null);
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
	});

	it('asks for one plan in every region, which is how the Scaling page applies it', async () => {
		await mount(grant());
		fireEvent.click(screen.getByRole('button', { name: /Add region/ }));
		await act(() => null);
		await pick('Region 2', 'eu-1');
		await pick('Plan 2', 'fabric-block-level-2');
		expect(screen.getByText(/Use one plan for every region/)).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
	});

	it('may keep only the organization region', async () => {
		clusterPlans = [
			{ regionId: 'us-1', region: 'US', planId: 'fabric-block-hobbyist', quantity: 1 },
			{ regionId: 'oreg-1', region: 'Private', planId: 'fabric-block-hobbyist', quantity: 1 },
		];
		await mount(grant());
		fireEvent.click(screen.getByRole('button', { name: 'Remove row 1' }));
		await act(() => null);
		fireEvent.click(submit());
		expect(sent).toHaveBeenCalledWith(expect.objectContaining({
			shape: [{ planId: 'fabric-block-hobbyist', regionId: 'oreg-1', quantity: 1 }],
		}));
	});

	it('keeps an organization region as it is, and sends a cleared end as a comp that never ends', async () => {
		clusterPlans = [
			{ regionId: 'us-1', region: 'US', planId: 'fabric-block-hobbyist', quantity: 1 },
			{ regionId: 'oreg-1', region: 'Private', planId: 'fabric-block-hobbyist', quantity: 3 },
		];
		await mount(grant());
		expect(screen.getByText(/organization regions stay as they are/)).toBeTruthy();
		expect(screen.queryByLabelText('Plan 2')).toBeNull();
		// The Scaling page runs one plan everywhere, and an organization region keeps its plan.
		await pick('Plan 1', 'fabric-block-level-2');
		expect(screen.getByText(/every region stays on fabric-block-hobbyist/)).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);

		await pick('Plan 1', 'fabric-block-hobbyist');
		fireEvent.click(screen.getByRole('button', { name: /Add region/ }));
		await act(() => null);
		await pick('Region 2', 'eu-1');
		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '' } });
		fireEvent.click(submit());
		expect(sent).toHaveBeenCalledWith(expect.objectContaining({
			shape: [
				{ planId: 'fabric-block-hobbyist', regionId: 'us-1' },
				{ planId: 'fabric-block-hobbyist', regionId: 'eu-1' },
				{ planId: 'fabric-block-hobbyist', regionId: 'oreg-1', quantity: 3 },
			],
			endsAt: null,
		}));
	});

	it('a trial needs an end for its comp', async () => {
		clusterPlans = [{ regionId: 'us-1', region: 'US', planId: 'fabric-block-level-0', quantity: 1 }];
		await mount(grant({ source: 'trial', shape: null, expiryPolicy: 'consumer-trial' }), 'open source maintainer');
		expect((screen.getByLabelText('Comp ends') as HTMLInputElement).value).toBe('');
		await pick('Plan 1', 'fabric-block-hobbyist');
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '2027-12-01T00:00' } });
		fireEvent.click(submit());
		expect(sent).toHaveBeenCalledWith(expect.objectContaining({
			replaceGrantId: 'cgr-a',
			shape: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }],
			endsAt: new Date('2027-12-01T00:00').toISOString(),
		}));
	});

	it('shows a refusal on the form and stays open', async () => {
		failure = Object.assign(new Error('Grant cgr-a is not the live grant of cluster clu-a (cgr-b is)'), {
			response: { status: 409 },
		});
		const onOpenChange = await mount(grant());
		await pick('Plan 1', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(screen.getByRole('alert').textContent).toMatch(/not the live grant/);
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
	});

	it('shows a pending comp, which a new one replaces, and withdraws it', async () => {
		grantOffer = { id: 'cgr-open', shape: [{ planId: 'fabric-block-level-2', regionId: 'us-1' }], endsAt: null };
		await mount(grant());
		expect(screen.getByText(/Pending comp: fabric-block-level-2 in US, with no end date/)).toBeTruthy();
		expect(submit().textContent).toBe('Replace pending comp');
		fireEvent.click(screen.getByRole('button', { name: 'Withdraw pending comp' }));
		expect(withdrawn).toHaveBeenCalledWith('clu-a');
		expect(toastSuccess).toHaveBeenCalledWith('Pending comp withdrawn');

		// Taken or withdrawn in the meantime: nothing was withdrawn, and the dialog says so.
		grantOffer = null;
		fireEvent.click(screen.getByRole('button', { name: 'Withdraw pending comp' }));
		expect(toastInfo).toHaveBeenCalledWith(expect.stringMatching(/no pending comp to withdraw/));
	});

	it('refuses a past end and an overlong reason on the form', async () => {
		await mount(grant());
		await pick('Plan 1', 'fabric-block-level-2');
		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '2020-01-01T00:00' } });
		expect(screen.getByText('The comp has to end in the future.')).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);

		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '2030-01-01T00:00' } });
		fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'x'.repeat(513) } });
		expect(screen.getByText('Keep the reason to 512 characters.')).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		expect(sent).not.toHaveBeenCalled();
	});

	it('refuses a self-hosted cluster, which central-manager does not offer comps to', async () => {
		clusterPlans = [{ regionId: null, region: 'Self-hosted', planId: 'fabric-block-hobbyist', quantity: 1 }];
		await mount(grant());
		expect(screen.getByText("A self-hosted cluster can't be offered a new comp.")).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
	});

	it('sends an end staff left alone as the comp has it, seconds included', async () => {
		const end = '2027-06-01T12:00:42.500Z';
		await mount(grant({ endsAt: end }));
		await pick('Plan 1', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(sent).toHaveBeenCalledWith(expect.objectContaining({ endsAt: end }));
	});
});
