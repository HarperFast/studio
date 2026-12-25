/** @vitest-environment jsdom */
import { describeCluster } from '@/features/clusters/lib/clusterListModel';
import type { Cluster, ClusterGrant, ClusterSyncSummary } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClusterCard as ClusterCardView } from './ClusterCard';
function ClusterCard({ cluster, syncSummary }: { cluster: Cluster; syncSummary?: ClusterSyncSummary }) {
	return <ClusterCardView item={describeCluster(cluster, undefined, syncSummary)} />;
}

const state = vi.hoisted(() => ({
	permissions: { view: true, create: true, update: true, remove: true },
	canRunContainerOps: true,
	copy: vi.fn(),
	terminate: vi.fn(),
	toast: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: state.toast, error: vi.fn(), dismiss: vi.fn() } }));
vi.mock(
	'@tanstack/react-query',
	async importOriginal => ({
		...await importOriginal<typeof import('@tanstack/react-query')>(),
		useQueryClient: () => ({ invalidateQueries: vi.fn() }),
	}),
);
vi.mock('@tanstack/react-router', () => ({
	useRouter: () => ({ navigate: vi.fn(), invalidate: vi.fn() }),
	Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => <a href={to} {...props}>{children}</a>,
}));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationClusterPermissions: () => state.permissions,
	useContainerOpsPermission: () => state.canRunContainerOps,
}));
vi.mock('@/hooks/useAuth', () => ({ useInstanceAuth: () => ({ user: null, isLoading: false }) }));
vi.mock('@/config/useInstanceClient', () => ({ useInstanceClient: () => ({}) }));
vi.mock('@/features/auth/store/authStore', () => ({ authStore: { checkForFabricConnect: () => false } }));
vi.mock('@/hooks/useLocalStorage', () => ({ useLocalStorage: () => [null, vi.fn()] }));
vi.mock('@/hooks/useCopyToClipboard', () => ({ useCopyToClipboard: () => [state.copy, state.copy] }));
vi.mock(
	'@/hooks/useClusterContainerOps',
	() => ({ useClusterContainerOps: () => ({ run: vi.fn(), isPending: false }) }),
);
vi.mock(
	'@/features/clusters/mutations/terminateCluster',
	async importOriginal => ({
		...await importOriginal<typeof import('@/features/clusters/mutations/terminateCluster')>(),
		useTerminateClusterMutation: () => ({ mutate: state.terminate, isPending: false }),
	}),
);
vi.mock('@/features/clusters/components/ClusterProgress', () => ({ ClusterProgress: () => null }));
vi.mock(
	'@/features/clusters/components/ClusterRestartStatus',
	() => ({ ClusterRestartStatus: () => <p>Restart status</p> }),
);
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
vi.mock('@/features/clusters/components/ClusterContainerOpModals', () => ({ ClusterContainerOpModals: () => null }));
vi.mock('@/features/clusters/components/SafeModeConfirmDialog', () => ({ SafeModeConfirmDialog: () => null }));

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});
afterEach(() => {
	cleanup();
	state.permissions = { view: true, create: true, update: true, remove: true };
	state.canRunContainerOps = true;
	state.copy.mockClear();
	state.terminate.mockReset();
	state.toast.mockClear();
});
const cluster = (overrides: Partial<Cluster> = {}): Cluster => ({
	id: 'clu-a',
	name: 'Production',
	organizationId: 'org-a',
	status: 'RUNNING',
	fqdn: 'api.example.test',
	plans: [{ planId: 'shared', region: 'US East' }],
	...overrides,
});

describe('ClusterCard', () => {
	it('renders the name, an honest status, and the existing open and copy actions', () => {
		render(<ClusterCard cluster={cluster()} />);
		expect(screen.getByRole('heading', { name: 'Production' })).toBeTruthy();
		expect(screen.getByText('Running')).toBeTruthy();
		// The status is said once, in the header pill: no "Cluster is running" filler under it.
		expect(screen.queryByText('Cluster is running')).toBeNull();
		expect(screen.getByRole('link', { name: 'Open Production' }).getAttribute('href')).toBe('/org-a/clu-a');
		fireEvent.click(screen.getByRole('button', { name: 'Copy host name' }));
		expect(state.copy).toHaveBeenCalledOnce();
	});

	it('opens the progress screen while a managed cluster is building or updating', () => {
		render(<ClusterCard cluster={cluster({ status: 'PROVISIONING' })} />);
		expect(screen.getByRole('link', { name: 'View progress for Production' }).getAttribute('href'))
			.toBe('/org-a/clu-a/starting-up');
		expect(screen.getByText('View progress')).toBeTruthy();
		cleanup();
		render(<ClusterCard cluster={cluster({ status: 'UPDATING' })} />);
		expect(screen.getByRole('link', { name: 'View progress for Production' }).getAttribute('href'))
			.toBe('/org-a/clu-a/scaling');
	});

	it('opens the overview of a cluster being deleted, where the delete reports, and offers no actions on it', () => {
		render(<ClusterCard cluster={cluster({ status: 'TERMINATING' })} />);
		expect(screen.getByRole('link', { name: 'View progress for Production' }).getAttribute('href'))
			.toBe('/org-a/clu-a');
		expect(screen.getAllByText('Terminating').length).toBeGreaterThan(0);
		expect(screen.queryByRole('button', { name: 'Cluster options' })).toBeNull();
		cleanup();
		state.permissions = { view: false, create: false, update: false, remove: false };
		render(<ClusterCard cluster={cluster({ status: 'TERMINATING' })} />);
		expect(screen.queryByRole('link')).toBeNull();
	});

	it.each([
		['the older central manager', { id: 'clu-a', deleted: true }, 'Cluster successfully terminated.'],
		[
			'an admitted delete',
			{ id: 'clu-a', workflowId: 'wf-1', status: 'TERMINATING' },
			'Cluster termination started. It stays listed as Terminating until every instance is gone.',
		],
	])('toasts what %s said about the delete', async (_which, answer, description) => {
		state.terminate.mockImplementation((_id: string, { onSuccess }: { onSuccess: (result: unknown) => void }) =>
			onSuccess(answer)
		);
		render(<ClusterCard cluster={cluster()} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));
		fireEvent.click(screen.getByRole('button', { name: 'Confirm terminate' }));

		expect(state.terminate).toHaveBeenCalledWith('clu-a', expect.anything());
		await vi.waitFor(() =>
			expect(state.toast).toHaveBeenCalledWith('Success', expect.objectContaining({ description }))
		);
	});

	it('follows a restart only for someone who may see the cluster', () => {
		render(<ClusterCard cluster={cluster()} />);
		expect(screen.getByText('Restart status')).toBeTruthy();
		cleanup();
		state.permissions = { view: false, create: true, update: true, remove: true };
		render(<ClusterCard cluster={cluster()} />);
		expect(screen.queryByText('Restart status')).toBeNull();
	});

	it.each([
		['terminating a managed cluster', 'shared', 'Terminate'],
		['removing a self-hosted cluster', 'self-hosted', 'Remove'],
	])('makes the user type the cluster name before %s', (_which, planId, action) => {
		render(<ClusterCard cluster={cluster({ plans: [{ planId, region: 'US East' }] })} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		fireEvent.click(screen.getByRole('menuitem', { name: action }));

		expect(screen.getByRole('button', { name: 'Confirm terminate' }).dataset.typedName).toBe('Production');
	});

	it.each([
		['Terminate', 'PROVISIONING', 'shared', 'Available once provisioning finishes.'],
		['Terminate', 'UPDATING', 'shared', 'Available once the update finishes.'],
		['Terminate', 'RESTARTING', 'shared', 'Available once the restart finishes.'],
		['Remove', 'UPDATING', 'self-hosted', 'Available once the update finishes.'],
	])('disables %s while the cluster is %s (%s), which central manager refuses, and says when it returns', (
		action,
		status,
		planId,
		reason,
	) => {
		render(<ClusterCard cluster={cluster({ status, plans: [{ planId, region: 'US East' }] })} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });

		const item = screen.getByRole('menuitem', { name: action });
		expect(item.getAttribute('aria-disabled')).toBe('true');
		expect(screen.getByText(reason)).toBeTruthy();
		fireEvent.click(item);
		expect(screen.queryByRole('button', { name: 'Confirm terminate', hidden: true })).toBeNull();
	});

	it('holds an already-open Terminate dialog once the cluster moves into a status central manager refuses', () => {
		const { rerender } = render(<ClusterCard cluster={cluster()} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));
		rerender(<ClusterCard cluster={cluster({ status: 'RESTARTING' })} />);

		const confirm = screen.getByRole('button', { name: 'Confirm terminate' }) as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		expect(screen.getByText('Blocked: Available once the restart finishes.')).toBeTruthy();
	});

	it('offers Terminate on a failed cluster, which central manager admits', () => {
		render(<ClusterCard cluster={cluster({ status: 'FAILED' })} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });

		expect(screen.getByRole('menuitem', { name: 'Terminate' }).getAttribute('aria-disabled')).toBeNull();
		expect(screen.queryByText(/^Available once/)).toBeNull();
	});

	it('leaves a right-click inside the delete dialog to the browser, not the card menu', () => {
		render(<ClusterCard cluster={cluster()} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate' }));

		const notCancelled = fireEvent.contextMenu(screen.getByRole('button', { name: 'Confirm terminate' }));
		expect(notCancelled).toBe(true);
		expect(screen.queryByRole('menu')).toBeNull();
	});

	it('opens the overview while a restart moves traffic away, where it reports, for anyone who can view it', () => {
		const restarting = { status: 'RESTARTING', restartStrategy: 'drained', workflowId: 'wf-1' };
		state.permissions = { view: true, create: false, update: false, remove: false };
		render(<ClusterCard cluster={cluster(restarting)} />);
		expect(screen.getByRole('link', { name: 'View progress for Production' }).getAttribute('href'))
			.toBe('/org-a/clu-a');
		expect(screen.getByText('View progress')).toBeTruthy();
		cleanup();
		state.permissions = { view: false, create: false, update: false, remove: false };
		render(<ClusterCard cluster={cluster(restarting)} />);
		expect(screen.queryByRole('link')).toBeNull();
	});

	it('offers no progress link for other non-active statuses', () => {
		for (const status of ['FAILED', 'STARTING', 'RESTARTING']) {
			render(<ClusterCard cluster={cluster({ status })} />);
			expect(screen.queryByRole('link', { name: /View progress/ }), status).toBeNull();
			expect(screen.queryByText('View progress'), status).toBeNull();
			cleanup();
		}
	});

	it('flags a running cluster whose members are still copying data, from the sync summary', () => {
		const { container } = render(
			<ClusterCard cluster={cluster()} syncSummary={{ syncing: 2, progress: 0.31 }} />,
		);
		expect(screen.getByText('Running')).toBeTruthy();
		expect(screen.getByText('Syncing · ~31%')).toBeTruthy();
		expect(container.querySelector('svg.lucide-refresh-cw')).toBeTruthy();
	});

	it('shows no sync chip without a summary or with nothing syncing', () => {
		render(<ClusterCard cluster={cluster()} syncSummary={{ syncing: 0 }} />);
		expect(screen.queryByText(/^Syncing/)).toBeNull();
		cleanup();
		render(<ClusterCard cluster={cluster()} />);
		expect(screen.queryByText(/^Syncing/)).toBeNull();
	});

	it('keeps stopped clusters reachable through instances and exposes the start action', () => {
		render(<ClusterCard cluster={cluster({ status: 'STOPPED' })} />);
		expect(screen.getByRole('link', { name: 'Open Production' }).getAttribute('href')).toBe('/org-a/clu-a/instances');
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		expect(screen.getByRole('menuitem', { name: 'Start' })).toBeTruthy();
	});

	it('leaves the container actions out for a cluster updater who cannot run them', () => {
		state.canRunContainerOps = false;
		render(<ClusterCard cluster={cluster()} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		expect(screen.getByRole('menuitem', { name: 'Edit Scaling' })).toBeTruthy();
		expect(screen.queryByText('Container')).toBeNull();
		for (const name of ['Restart', 'Restart in safe mode', 'Stop']) {
			expect(screen.queryByRole('menuitem', { name })).toBeNull();
		}
	});

	it('preserves finish-setup navigation without a competing whole-card link', () => {
		render(<ClusterCard cluster={cluster({ resetPassword: true })} />);
		expect(screen.queryByRole('link', { name: 'Open Production' })).toBeNull();
		expect(screen.getByRole('link', { name: 'Set Password on Production' }).getAttribute('href')).toBe(
			'/org-a/clu-a/finish-setup',
		);
		expect(screen.getByText('Setup required')).toBeTruthy();
	});

	it('does not grant card navigation or mutating menu actions to a user without permissions', () => {
		state.permissions = { view: false, create: false, update: false, remove: false };
		render(<ClusterCard cluster={cluster()} />);
		expect(screen.queryByRole('link')).toBeNull();
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		expect(screen.queryByRole('menuitem', { name: 'Terminate' })).toBeNull();
		expect(screen.queryByRole('menuitem', { name: 'Edit Version' })).toBeNull();
	});

	it('makes failures and pending upgrades visible on the card', () => {
		const view = render(<ClusterCard cluster={cluster({ status: 'FAILED' })} />);
		expect(screen.getByText('Failure reported')).toBeTruthy();
		expect(screen.getByText('Open cluster options to retry or manage this cluster.')).toBeTruthy();
		state.permissions.create = false;
		view.rerender(<ClusterCard cluster={cluster({ status: 'FAILED' })} />);
		expect(screen.queryByText('Open cluster options to retry or manage this cluster.')).toBeNull();
		view.rerender(<ClusterCard cluster={cluster({ status: 'PENDING_UPGRADE' })} />);
		expect(screen.getByText('Upgrade pending')).toBeTruthy();
	});
});

// The epic's grant-aware pills, rendered through stage's summary model like everything else above.
const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const trialCluster = (grant: Partial<ClusterGrant> | null, overrides: Partial<Cluster> = {}): Cluster =>
	cluster({
		id: 'clu-test',
		name: 'Test Cluster',
		organizationId: 'org-test',
		fqdn: 'test.example.harperfabric.com',
		plans: [{ planId: 'fabric-block-trial', regionId: 'us-1' }],
		grant: grant && {
			id: 'cgr-test',
			source: 'trial',
			status: 'ACTIVE',
			isActive: true,
			startsAt: daysFromNow(-1),
			endsAt: daysFromNow(29),
			cycleAnchor: null,
			expiryPolicy: 'consumer-trial',
			currentStage: null,
			stageUpdatedAt: null,
			allowedPlanIds: null,
			allowedRegionIds: null,
			timeline: null,
			...grant,
		},
		...overrides,
	} as Partial<Cluster>);

describe('ClusterCard — trial reminder', () => {
	it('shows a Trial pill and its end date for a healthy trial', () => {
		render(<ClusterCard cluster={trialCluster({})} />);
		expect(screen.getByText('Trial').getAttribute('title')).toMatch(/^Trial ends /);
		expect(screen.getByText(/^Ends [A-Z][a-z]{2} \d{1,2}$/)).toBeTruthy();
	});

	it('shows a green Comped pill and its end date for a comp that ends', () => {
		render(<ClusterCard cluster={trialCluster({ source: 'comped', expiryPolicy: 'comped' })} />);
		const pill = screen.getByText('Comped');
		expect(pill.getAttribute('title')).toMatch(/^Comped ends /);
		expect(pill.className).toContain('green');
		expect(screen.getByText(/^Ends [A-Z][a-z]{2} \d{1,2}$/)).toBeTruthy();
		expect(screen.queryByText('Trial')).toBeNull();
	});

	it('shows nothing extra for a purchased plan', () => {
		render(<ClusterCard cluster={trialCluster({ source: 'purchased', expiryPolicy: null })} />);
		expect(screen.queryByText(/^Trial/)).toBeNull();
	});

	// The reminder and the countdown share a slot; once the runner stages the grant, only the
	// countdown is shown.
	it('gives way to the expiry countdown once the trial is staged', () => {
		render(<ClusterCard cluster={trialCluster({ currentStage: 'WARNED', endsAt: daysFromNow(5) })} />);
		expect(screen.queryByText(/^Trial/)).toBeNull();
		expect(screen.getByText('Ends in 5 days')).toBeTruthy();
		expect(screen.getByText(/^[A-Z][a-z]{2} \d{1,2}$/), 'the end date beside the countdown').toBeTruthy();
	});
});

// Both upgrade states share the AWAITING_PLAN stage; only the one still in flight may spin.
describe('ClusterCard — upgrade badge', () => {
	it('spins while the upgrade is applying', () => {
		render(
			<ClusterCard
				cluster={trialCluster({ source: 'purchased', expiryPolicy: 'conversion-pending' }, {
					conversionState: 'APPLYING',
				})}
			/>,
		);
		expect(screen.getByText('Upgrading').querySelector('[class~="motion-safe:animate-spin"]')).not.toBeNull();
	});

	it('does not spin once the upgrade has failed', () => {
		render(<ClusterCard cluster={trialCluster({}, { conversionState: 'FAILED' })} />);
		expect(screen.getByText('Upgrade failed').querySelector('[class~="motion-safe:animate-spin"]')).toBeNull();
	});
});

// Same gate as ClusterStateMenu, keyed on the server's: a plan-ended cluster refuses Start (402) but
// still admits Stop and Restart while it is up.
describe('ClusterCard — container actions once the plan has ended', () => {
	const lapsed = { isActive: false, status: 'EXPIRED', source: 'trial' } as Cluster['grant'];
	const menuFor = (c: Cluster) => {
		render(<ClusterCard cluster={c} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		return screen.getAllByRole('menuitem').map(node => (node.textContent ?? '').trim());
	};

	it('drops the container group from a stopped cluster whose plan has ended', () => {
		const items = menuFor(cluster({ status: 'STOPPED', suspendedReason: 'PLAN_ENDED', grant: lapsed }));
		expect(screen.queryByText('Container')).toBeNull();
		expect(items).not.toContain('Start');
	});

	it('keeps Stop on a running cluster whose plan has ended, but never Start', () => {
		const items = menuFor(cluster({ status: 'RUNNING', suspendedReason: 'PLAN_ENDED', grant: lapsed }));
		expect(items).toContain('Stop');
		expect(items).not.toContain('Start');
	});
});

describe('ClusterCard — stopped over a failed payment', () => {
	const purchased = { isActive: true, status: 'ACTIVE', source: 'purchased' } as Cluster['grant'];
	const paymentStopped = cluster({
		status: 'STOPPED',
		resetPassword: true,
		suspendedReason: 'PAYMENT_FAILED',
		lastContainerActionBy: 'unpaid-invoices',
		grant: purchased,
	});

	it('names the payment in its own pill', () => {
		render(<ClusterCard cluster={paymentStopped} />);
		const pill = screen.getByText('Payment failed');
		expect(pill.getAttribute('title')).toContain('starts again automatically');
	});

	it('offers no Start', () => {
		render(<ClusterCard cluster={paymentStopped} />);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Cluster options' }), { button: 0, ctrlKey: false });
		const items = screen.getAllByRole('menuitem').map(node => (node.textContent ?? '').trim());
		expect(items).not.toContain('Start');
		expect(items).not.toContain('Start in safe mode');
	});

	it('does not spin the payment pill while a conversion is marked as applying', () => {
		render(<ClusterCard cluster={{ ...paymentStopped, conversionState: 'APPLYING' }} />);
		expect(screen.getByText('Payment failed').querySelector('[class~="motion-safe:animate-spin"]')).toBeNull();
	});
});
