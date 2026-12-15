/**
 * @vitest-environment jsdom
 */
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MovePlanModal } from './MovePlanModal';

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock('sonner', () => ({
	toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) },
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
let clusterPlans: { regionId: string | null; region: string; planId: string; quantity: number }[] = [
	{ regionId: 'us-1', region: 'US', planId: 'fabric-block-hobbyist', quantity: 1 },
];
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({ queryKey: [clusterId] }),
	useClusterInfo: (clusterId: string | false) => ({
		data: clusterId ? { id: clusterId, plans: clusterPlans } : undefined,
		isLoading: false,
	}),
}));

const move = vi.fn();
let failure: unknown = null;
vi.mock('@/features/admin/grants/mutations/useMovePlan', () => ({
	useMovePlanMutation: () => ({
		mutate: (
			input: unknown,
			opts?: { onSuccess?: (r: unknown) => void; onError?: (e: unknown) => void; onSettled?: () => void },
		) => {
			move(input);
			if (failure) { opts?.onError?.(failure); }
			else { opts?.onSuccess?.({ id: 'cgr-new', replacedGrantId: 'cgr-a' }); }
			opts?.onSettled?.();
		},
		isPending: false,
	}),
}));

afterEach(() => {
	cleanup();
	move.mockClear();
	toastSuccess.mockClear();
	toastError.mockClear();
	failure = null;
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
			<MovePlanModal open onOpenChange={onOpenChange} moving={{ grant: g, reason }} />
		</TestProvider>,
	);
	await act(() => null);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	return onOpenChange;
}

async function pick(label: string, option: string) {
	fireEvent.keyDown(screen.getByLabelText(label), { key: 'ArrowDown' });
	await act(() => null);
	fireEvent.click(screen.getByRole('option', { name: option }));
	await act(() => null);
}
const submit = () => screen.getByRole('button', { name: 'Move plan' });

describe('MovePlanModal', () => {
	it('offers each region only the active plans central-manager allows a move to', async () => {
		await mount(grant());
		fireEvent.keyDown(screen.getByLabelText('Plan for US'), { key: 'ArrowDown' });
		await act(() => null);
		expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
			'fabric-block-hobbyist',
			'fabric-block-level-2',
		]);
	});

	it('moves a comped cluster, keeping its end when staff leave it', async () => {
		const onOpenChange = await mount(grant());
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		await pick('Plan for US', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(move).toHaveBeenCalledWith({
			clusterId: 'clu-a',
			replaceGrantId: 'cgr-a',
			shape: [{ planId: 'fabric-block-level-2', regionId: 'us-1' }],
			reason: 'customer upgraded',
		});
		expect(toastSuccess).toHaveBeenCalled();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("keeps an org region's quantity, and sends a cleared end as an open-ended comp", async () => {
		clusterPlans = [{ regionId: 'oreg-1', region: 'Private', planId: 'fabric-block-hobbyist', quantity: 3 }];
		await mount(grant());
		await pick('Plan for Private', 'fabric-block-level-2');
		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '' } });
		fireEvent.click(submit());
		expect(move).toHaveBeenCalledWith(expect.objectContaining({
			shape: [{ planId: 'fabric-block-level-2', regionId: 'oreg-1', quantity: 3 }],
			endsAt: null,
		}));
	});

	it('a trial needs an end for its comp', async () => {
		clusterPlans = [{ regionId: 'us-1', region: 'US', planId: 'fabric-block-level-0', quantity: 1 }];
		await mount(grant({ source: 'trial', shape: null, expiryPolicy: 'consumer-trial' }), 'open source maintainer');
		expect((screen.getByLabelText('Comp ends') as HTMLInputElement).value).toBe('');
		await pick('Plan for US', 'fabric-block-hobbyist');
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '2027-12-01T00:00' } });
		fireEvent.click(submit());
		expect(move).toHaveBeenCalledWith(expect.objectContaining({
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
		await pick('Plan for US', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(screen.getByRole('alert').textContent).toMatch(/not the live grant/);
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
	});

	it('closes and says to check the list when the outcome is unknown', async () => {
		failure = Object.assign(new Error('Request failed'), { response: { status: 502 } });
		const onOpenChange = await mount(grant());
		await pick('Plan for US', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(toastError).toHaveBeenCalledWith('Could not confirm the cluster moved', expect.anything());
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('refuses a past end and an overlong reason on the form', async () => {
		await mount(grant());
		await pick('Plan for US', 'fabric-block-level-2');
		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '2020-01-01T00:00' } });
		expect(screen.getByText('The comp has to end in the future.')).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);

		fireEvent.change(screen.getByLabelText('Comp ends'), { target: { value: '2030-01-01T00:00' } });
		fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'x'.repeat(513) } });
		expect(screen.getByText('Keep the reason to 512 characters.')).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
		expect(move).not.toHaveBeenCalled();
	});

	it('says so when a region runs a plan the catalogue does not list', async () => {
		clusterPlans = [{ regionId: 'us-1', region: 'US', planId: 'fabric-block-legacy', quantity: 1 }];
		await mount(grant());
		expect(screen.getByText(/Not in the plan catalogue/)).toBeTruthy();
		expect((submit() as HTMLButtonElement).disabled).toBe(true);
	});

	it('sends a self-hosted row with no region id as null', async () => {
		clusterPlans = [{ regionId: null, region: 'Self-hosted', planId: 'fabric-block-hobbyist', quantity: 1 }];
		await mount(grant());
		await pick('Plan for Self-hosted', 'fabric-block-level-2');
		fireEvent.click(submit());
		expect(move).toHaveBeenCalledWith(expect.objectContaining({
			shape: [{ planId: 'fabric-block-level-2', regionId: null }],
		}));
	});
});
