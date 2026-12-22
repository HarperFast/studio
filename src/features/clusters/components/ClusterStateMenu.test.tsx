/** @vitest-environment jsdom */
import type { Cluster, User } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClusterStateMenu } from './ClusterStateMenu';

const state = vi.hoisted(() => ({ user: null as unknown, run: vi.fn(), terminate: vi.fn(), toast: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: state.toast, error: vi.fn(), dismiss: vi.fn() } }));
vi.mock(
	'@tanstack/react-query',
	async importOriginal => ({
		...await importOriginal<typeof import('@tanstack/react-query')>(),
		useQueryClient: () => ({ invalidateQueries: vi.fn() }),
	}),
);
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({}), useRouter: () => ({ navigate: vi.fn() }) }));
// Only the signed-in user is faked, so the real permission hooks gate the menu.
vi.mock(
	'@/hooks/useAuth',
	async importOriginal => ({
		...await importOriginal<typeof import('@/hooks/useAuth')>(),
		useCloudAuth: () => ({ user: state.user }),
	}),
);
vi.mock(
	'@/hooks/useClusterContainerOps',
	() => ({ useClusterContainerOps: () => ({ run: state.run, isPending: false }) }),
);
vi.mock(
	'@/features/clusters/mutations/terminateCluster',
	async importOriginal => ({
		...await importOriginal<typeof import('@/features/clusters/mutations/terminateCluster')>(),
		useTerminateClusterMutation: () => ({ mutate: state.terminate, isPending: false }),
	}),
);
vi.mock('@/features/clusters/components/ClusterContainerOpModals', () => ({
	ClusterContainerOpModals: ({ restartOpen }: { restartOpen: boolean }) => restartOpen ? <p>Restart dialog</p> : null,
}));
vi.mock('@/features/clusters/components/SafeModeConfirmDialog', () => ({ SafeModeConfirmDialog: () => null }));
vi.mock('@/components/ConfirmDeletionModal', () => ({
	ConfirmDeletionModal: (
		{ isModalOpen, deletionConfirmed, requireTypedName, nameOfThingBeingDeleted, confirmBlockedBy }: {
			isModalOpen: boolean;
			deletionConfirmed: () => void;
			requireTypedName?: boolean;
			nameOfThingBeingDeleted?: string;
			confirmBlockedBy?: string;
		},
	) =>
		isModalOpen
			? (
				<>
					{confirmBlockedBy && <p>Blocked: {confirmBlockedBy}</p>}
					<button
						type="button"
						data-typed-name={requireTypedName ? nameOfThingBeingDeleted : undefined}
						disabled={!!confirmBlockedBy}
						onClick={deletionConfirmed}
					>
						Confirm terminate
					</button>
				</>
			)
			: null,
}));

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	// The tooltip's arrow measures itself.
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});
afterEach(() => {
	cleanup();
	state.run.mockClear();
	state.terminate.mockReset();
	state.toast.mockClear();
});

const ORG = 'org-a';
const CONTAINER_OPS = ['Start', 'Start in safe mode', 'Restart', 'Restart in safe mode', 'Stop'];
const cluster = (overrides: Partial<Cluster> = {}): Cluster => ({
	id: 'clu-a',
	name: 'Production',
	organizationId: ORG,
	status: 'RUNNING',
	fqdn: 'api.example.test',
	plans: [{ planId: 'shared', region: 'US East' }],
	...overrides,
});
// Central manager's aggregated role shape: an admin by name, with super_user false like every org role.
const member = (role: string, clusters: { update: boolean; delete: boolean }) =>
	({
		fabricRole: 'least_privileged',
		staffPermissions: [],
		roles: {
			[ORG]: {
				role,
				organization: { id: ORG, clusters: { create: false, view: true, ...clusters, resources: [] } },
				permission: { super_user: false, structure_user: [] },
			},
		},
	}) as unknown as User;
const openMenu = () =>
	fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster actions' }), { button: 0, ctrlKey: false });
const isDisabled = (name: string) => screen.getByRole('menuitem', { name }).getAttribute('aria-disabled') === 'true';

describe('ClusterStateMenu', () => {
	it('disables container ops for a cluster updater who is not an org admin, and says why', async () => {
		state.user = member('operators', { update: true, delete: true });
		render(<ClusterStateMenu cluster={cluster()} />);
		openMenu();

		expect(CONTAINER_OPS.filter(isDisabled)).toEqual(CONTAINER_OPS);
		expect(isDisabled('Terminate')).toBe(false);
		expect(screen.getByText('Requires an organization admin')).toBeTruthy();

		// Disabled items take no pointer events, so the hover lands on their wrapper.
		fireEvent.pointerMove(screen.getByRole('menuitem', { name: 'Restart' }).parentElement!);
		expect((await screen.findByRole('tooltip')).textContent).toBe(
			'Only an organization administrator can start, stop, or restart this cluster.',
		);
	});

	it('runs nothing from a disabled container op, even on a dispatched click', () => {
		state.user = member('operators', { update: true, delete: true });
		render(<ClusterStateMenu cluster={cluster()} />);
		openMenu();
		for (const name of CONTAINER_OPS) { fireEvent.click(screen.getByRole('menuitem', { name })); }

		expect(state.run).not.toHaveBeenCalled();
		expect(screen.queryByText('Restart dialog')).toBeNull();
	});

	it('enables the ops that fit the cluster status for an org admin', () => {
		state.user = member('admin', { update: true, delete: true });
		render(<ClusterStateMenu cluster={cluster()} />);
		openMenu();

		expect(CONTAINER_OPS.filter(name => !isDisabled(name))).toEqual(['Restart', 'Restart in safe mode', 'Stop']);
		expect(screen.queryByText('Requires an organization admin')).toBeNull();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Restart' }));
		expect(screen.getByText('Restart dialog')).toBeTruthy();
	});

	it('offers the ops to staff holding instance:update even without any cluster grant', () => {
		state.user = { fabricRole: 'fabric_support', staffPermissions: ['instance:update'], roles: {} };
		render(<ClusterStateMenu cluster={cluster({ status: 'STOPPED' })} />);
		openMenu();

		expect(isDisabled('Terminate')).toBe(true);
		fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
		expect(state.run).toHaveBeenCalledWith('start', { safeMode: false, strategy: 'parallel' });
	});

	it('says the termination started, not finished, when central manager only admitted it', async () => {
		state.user = member('admin', { update: true, delete: true });
		state.terminate.mockImplementation((_id: string, { onSuccess }: { onSuccess: (result: unknown) => void }) =>
			onSuccess({ id: 'clu-a', workflowId: 'wf-1', status: 'TERMINATING' })
		);
		render(<ClusterStateMenu cluster={cluster()} />);
		openMenu();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));
		const confirm = screen.getByRole('button', { name: 'Confirm terminate' });
		expect(confirm.dataset.typedName).toBe('Production');
		fireEvent.click(confirm);

		expect(state.terminate).toHaveBeenCalledWith('clu-a', expect.anything());
		await vi.waitFor(() =>
			expect(state.toast).toHaveBeenCalledWith(
				'Success',
				expect.objectContaining({
					description: 'Cluster termination started. It stays listed as Terminating until every instance is gone.',
				}),
			)
		);
	});

	it.each([
		['PROVISIONING', 'Available once provisioning finishes.'],
		['UPDATING', 'Available once the update finishes.'],
		['STARTING', 'Available once the cluster has started.'],
		['STOPPING', 'Available once the cluster has stopped.'],
		['RESTARTING', 'Available once the restart finishes.'],
	])('disables Terminate while the cluster is %s, which central manager refuses, and says when it returns', (
		status,
		reason,
	) => {
		state.user = member('admin', { update: true, delete: true });
		render(<ClusterStateMenu cluster={cluster({ status })} />);
		openMenu();

		expect(isDisabled('Terminate')).toBe(true);
		expect(screen.getByText(reason)).toBeTruthy();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));
		expect(screen.queryByRole('button', { name: 'Confirm terminate', hidden: true })).toBeNull();
	});

	it('does not refuse Terminate on a TERMINATING cluster, which central manager admits, should a screen offer it there', () => {
		state.user = member('admin', { update: true, delete: true });
		render(<ClusterStateMenu cluster={cluster({ status: 'TERMINATING' })} />);
		openMenu();

		expect(isDisabled('Terminate')).toBe(false);
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));
		expect(screen.getByRole('button', { name: 'Confirm terminate' })).toBeTruthy();
	});

	it('holds an already-open Terminate dialog once the cluster moves into a status central manager refuses', () => {
		state.user = member('admin', { update: true, delete: true });
		const { rerender } = render(<ClusterStateMenu cluster={cluster()} />);
		openMenu();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));
		rerender(<ClusterStateMenu cluster={cluster({ status: 'UPDATING' })} />);

		const confirm = screen.getByRole('button', { name: 'Confirm terminate' }) as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		expect(screen.getByText('Blocked: Available once the update finishes.')).toBeTruthy();
	});

	it('gives no status reason to someone who cannot terminate the cluster anyway', () => {
		state.user = member('developers', { update: true, delete: false });
		render(<ClusterStateMenu cluster={cluster({ status: 'UPDATING' })} />);
		openMenu();

		expect(isDisabled('Terminate')).toBe(true);
		expect(screen.queryByText('Available once the update finishes.')).toBeNull();
	});

	it('renders nothing for a member who can only view the cluster', () => {
		state.user = member('viewers', { update: false, delete: false });
		render(<ClusterStateMenu cluster={cluster()} />);
		expect(screen.queryByRole('button', { name: 'Cluster actions' })).toBeNull();
	});
});

// A plan-ended cluster is not necessarily a stopped one. central-manager writes `suspendedReason`
// BEFORE it stops the cluster and defers to a later pass if the cluster is mid-transition, so
// RUNNING or PARTIAL with a lapsed grant is a real, persistent state — and its container gate
// admits `stop` unconditionally. Hiding the whole group on "start is blocked" left a customer's
// running, billing cluster with Terminate as its only control.
const lapsedGrant = { isActive: false, status: 'EXPIRED', source: 'trial' } as Cluster['grant'];
const menuItemsFor = (c: Cluster) => {
	state.user = member('admin', { update: true, delete: true });
	render(<ClusterStateMenu cluster={c} />);
	openMenu();
	return screen.getAllByRole('menuitem').map(node => (node.textContent ?? '').trim());
};

describe('ClusterStateMenu — a suspended cluster that is still up', () => {
	it('keeps Stop and Restart on a RUNNING cluster whose plan has ended', () => {
		const items = menuItemsFor(cluster({ status: 'RUNNING', suspendedReason: 'PLAN_ENDED', grant: lapsedGrant }));
		// The server admits `stop` unconditionally — taking it away strands a billing cluster.
		expect(items).toContain('Stop');
		expect(items).toContain('Restart');
		expect(items).toContain('Terminate');
	});

	it('keeps them on a PARTIAL cluster too', () => {
		const items = menuItemsFor(cluster({ status: 'PARTIAL', suspendedReason: 'PLAN_ENDED', grant: lapsedGrant }));
		expect(items).toContain('Stop');
	});

	// Start is the one action the server refuses with a 402, so it is offered but not usable.
	it('disables Start rather than pretending it will work', () => {
		menuItemsFor(cluster({ status: 'PARTIAL', suspendedReason: 'PLAN_ENDED', grant: lapsedGrant }));
		expect(isDisabled('Start')).toBe(true);
		expect(isDisabled('Stop')).toBe(false);
	});
});

describe('ClusterStateMenu — a suspended cluster that is down', () => {
	// Here the group really would be a heading over two refused Starts, so it goes.
	it('drops the container group entirely, leaving Terminate', () => {
		const items = menuItemsFor(cluster({ status: 'STOPPED', suspendedReason: 'PLAN_ENDED', grant: lapsedGrant }));
		expect(items).toEqual(['Terminate']);
	});

	it('shows no menu at all to someone who cannot terminate it either', () => {
		state.user = member('developers', { update: true, delete: false });
		render(
			<ClusterStateMenu cluster={cluster({ status: 'STOPPED', suspendedReason: 'PLAN_ENDED', grant: lapsedGrant })} />,
		);
		expect(screen.queryByRole('button', { name: 'Cluster actions' })).toBeNull();
	});

	it('keeps the full group for an ordinary stopped cluster', () => {
		const items = menuItemsFor(cluster({ status: 'STOPPED' }));
		expect(items).toContain('Start');
		expect(items).toContain('Stop');
	});
});

describe('ClusterStateMenu — stopped over a failed payment', () => {
	it('drops the container group although the grant is still live', () => {
		const purchased = { isActive: true, status: 'ACTIVE', source: 'purchased' } as Cluster['grant'];
		const items = menuItemsFor(cluster({ status: 'STOPPED', suspendedReason: 'PAYMENT_FAILED', grant: purchased }));
		expect(items).toEqual(['Terminate']);
	});
});
