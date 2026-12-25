/**
 * @vitest-environment jsdom
 */
import { apiClient } from '@/config/apiClient';
import type { WorkflowRow } from '@/features/admin/workflows/workflowAdminApi';
import type { ClusterWorkflow } from '@/features/cluster/queries/clusterWorkflow';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterWorkflowNotice } from './ClusterWorkflowNotice';

vi.mock('@/config/apiClient', () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
const mockedGet = vi.mocked(apiClient.get);
const mockedPost = vi.mocked(apiClient.post);
const perms = vi.hoisted(() => ({ update: true, containerOps: true }));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationClusterPermissions: () => perms,
	useContainerOpsPermission: () => perms.containerOps,
}));

const auth = vi.hoisted(() => ({ canRead: false }));
vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: () => auth.canRead }));

const location = vi.hoisted(() => ({ pathname: '/org-1/clu-1/instances' }));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, params, children }: { to: string; params: Record<string, string>; children: React.ReactNode }) => (
		<a href={to.replace(/\$(\w+)/g, (_match, name: string) => params[name])}>{children}</a>
	),
	useParams: () => ({ organizationId: 'org-1' }),
	useLocation: ({ select }: { select: (value: { pathname: string }) => unknown }) => select(location),
}));

const resend = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, error: null as Error | null }));
vi.mock('@/features/clusters/mutations/setDomainIdsOnCluster', () => ({ useSetDomainIdsOnCluster: () => resend }));

vi.mock(
	'@/react-query/queryClient',
	() => ({ describeError: (error: Error) => ({ message: `described: ${error.message}` }) }),
);

vi.mock('@/lib/restart/restartTracker', () => ({ nextObservationStamp: () => 0, syncRestartsFromCluster: () => {} }));

const upgrade: WorkflowRow = {
	id: 'wf-1',
	type: 'UPDATE_HARPER_VERSION',
	status: 'RUNNING',
	phase: 'run',
	clusterId: 'clu-1',
	step: 'batch/b2/members/ins-2/waitUntilRunning',
	state: { batchIds: ['b1', 'b2'], batches: { b1: ['ins-1'], b2: ['ins-2'] }, lastBatchFinished: 'b1' },
};
const isWorkflowRead = (url: unknown) => String(url).startsWith('/Admin/Workflow/');
const isCustomerRead = (url: unknown) => String(url) === '/Cluster/clu-1/workflow';
const notFound = () =>
	new AxiosError('Request failed with status code 404', '404', undefined, undefined, {
		status: 404,
		statusText: 'Not Found',
		data: {},
		headers: {},
		config: { headers: new AxiosHeaders() },
	});
const stopped: ClusterWorkflow = {
	id: 'wf-1',
	type: 'UPDATE_HARPER_VERSION',
	status: 'PAUSED',
	phase: 'run',
	pause: { reason: 'unknown' },
	failedInstanceIds: ['ins-2'],
};
const instances = [
	{ id: 'ins-1', name: 'us-1.dc.example.dev', status: 'RUNNING', version: '5.3.2' },
	{ id: 'ins-2', name: 'eu-1.dc.example.dev', status: 'FAILED', version: '5.3.0' },
];
const customerSees = (
	row: Partial<ClusterWorkflow> | null,
	{
		heldBy = 'wf-1' as string | null,
		clusterInstances = instances as unknown[],
		pinned = [] as string[] | null,
	} = {},
) => {
	mockedGet.mockImplementation(async (url: string) => {
		if (String(url) === '/HarperVersions/') {
			if (!pinned) { throw new AxiosError('Request failed with status code 503'); }
			return { data: { value: pinned.map((version) => ({ name: `org-${version}`, version, scoped: true })) } };
		}
		if (isCustomerRead(url)) {
			if (!row) { throw notFound(); }
			return { data: { ...stopped, ...row } };
		}
		return { data: { id: 'clu-1', workflowId: heldBy, instances: clusterInstances } };
	});
};

let client = new QueryClient();
const noticeTree = (workflowId: string | null = 'wf-1') => (
	<QueryClientProvider client={client}>
		<ClusterWorkflowNotice clusterId="clu-1" workflowId={workflowId} />
	</QueryClientProvider>
);
function renderNotice(workflowId: string | null = 'wf-1') {
	client = new QueryClient();
	return render(noticeTree(workflowId));
}

describe('ClusterWorkflowNotice', () => {
	beforeEach(() => {
		perms.update = true;
		mockedPost.mockReset();
		mockedPost.mockResolvedValue({ data: {} });
		mockedGet.mockReset();
		mockedGet.mockImplementation(async (url: string) => {
			if (isWorkflowRead(url)) { return { data: [{ ...upgrade, id: 'wf-other' }, upgrade] }; }
			if (isCustomerRead(url)) {
				return { data: { ...stopped, status: 'RUNNING', pause: null } };
			}
			return { data: { id: 'clu-1', workflowId: 'wf-1' } };
		});
	});
	afterEach(cleanup);

	it('renders nothing while no workflow holds the cluster', () => {
		const { container } = renderNotice(null);
		expect(container.textContent).toBe('');
	});

	it('shows customers the plain state while it runs, and never asks the admin endpoint', async () => {
		auth.canRead = false;
		renderNotice();
		expect(screen.getByText('Update in progress')).toBeTruthy();
		await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
		expect(screen.getByText('Update in progress')).toBeTruthy();
		expect(screen.queryByText(/wf-1/)).toBeNull();
		expect(mockedGet.mock.calls.some(([url]) => isWorkflowRead(url))).toBe(false);
	});

	it('shows staff the step and batch from the cluster’s active row, with a link to the workflow', async () => {
		auth.canRead = true;
		renderNotice();
		await waitFor(() => expect(mockedGet).toHaveBeenCalledWith('/Admin/Workflow/?active=true&clusterId=clu-1'));
		expect(await screen.findByText('Harper version upgrade in progress')).toBeTruthy();
		expect(screen.getByText(/running · batch 2 of 2, member 1 of 1: waitUntilRunning/)).toBeTruthy();
		expect(screen.getByRole('link').getAttribute('href')).toBe('/admin/workflows/wf-1');
	});

	it('says how far an undoing upgrade got, not that every batch finished', async () => {
		auth.canRead = true;
		mockedGet.mockImplementation(async (url: string) =>
			isWorkflowRead(url)
				? {
					data: [{
						...upgrade,
						status: 'UNDOING',
						phase: 'undo',
						state: { batchIds: ['b1', 'b2', 'b3'], lastBatchFinished: 'b1' },
					}],
				}
				: { data: {} }
		);
		renderNotice();
		expect(await screen.findByText(/1 of 3 batches finished/)).toBeTruthy();
	});

	it('still names the step of a workflow without batches', async () => {
		auth.canRead = true;
		mockedGet.mockImplementation(async (url: string) =>
			isWorkflowRead(url)
				? {
					data: [{ ...upgrade, type: 'UPDATE_RECORD_LOCKS', step: 'restartInstances', state: { recordLocks: true } }],
				}
				: { data: {} }
		);
		renderNotice();
		expect(await screen.findByText(/running · restartInstances/)).toBeTruthy();
	});

	it('falls back to the plain state for staff when the workflow cannot be read', async () => {
		auth.canRead = true;
		mockedGet.mockImplementation(async (url: string) => {
			if (isWorkflowRead(url)) { throw new AxiosError('Request failed with status code 503'); }
			return { data: { id: 'clu-1', workflowId: 'wf-1' } };
		});
		renderNotice();
		await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isWorkflowRead(url))).toBe(true));
		expect(screen.getByText('Update in progress')).toBeTruthy();
	});

	it('falls back to the plain state when the cluster’s workflow is not in the active list', async () => {
		auth.canRead = true;
		mockedGet.mockImplementation(async (url: string) =>
			isWorkflowRead(url) ? { data: [{ ...upgrade, id: 'wf-other' }] } : { data: {} }
		);
		renderNotice();
		await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isWorkflowRead(url))).toBe(true));
		expect(screen.getByText('Update in progress')).toBeTruthy();
	});

	describe('a customer’s paused workflow', () => {
		beforeEach(() => {
			auth.canRead = false;
		});

		it('says what stopped, by instance name, with nothing to send', async () => {
			customerSees({});
			renderNotice();
			expect(await screen.findByText('Harper version upgrade stopped')).toBeTruthy();
			expect(await screen.findByText('Instance eu-1.dc.example.dev didn’t finish updating.')).toBeTruthy();
			expect(screen.getByText('Other changes to this cluster wait until it continues.')).toBeTruthy();
			expect(screen.queryByRole('button')).toBeNull();
			expect(mockedPost).not.toHaveBeenCalled();
		});

		it('names an instance the cluster record doesn’t list by its id, and counts several', async () => {
			customerSees({ failedInstanceIds: ['ins-9'] });
			const { unmount } = renderNotice();
			expect(await screen.findByText(/Instance ins-9 didn’t finish updating/)).toBeTruthy();
			unmount();
			customerSees({ failedInstanceIds: ['ins-2', 'ins-3'] });
			renderNotice();
			expect(await screen.findByText(/2 instances didn’t finish updating/)).toBeTruthy();
		});

		it('uses central manager’s message when it names no instance', async () => {
			customerSees({ failedInstanceIds: [], message: 'Putting the cluster back in service failed.' });
			renderNotice();
			expect(await screen.findByText('Putting the cluster back in service failed.')).toBeTruthy();
		});

		it('explains a failed cleanup with nothing else to go on', async () => {
			customerSees({ failedInstanceIds: [], pause: { reason: 'finalize-failed' } });
			renderNotice();
			expect(await screen.findByText(/last step didn’t finish/)).toBeTruthy();
		});

		it('says an operator pause is ours', async () => {
			customerSees({ pause: { reason: 'command' } });
			renderNotice();
			expect(await screen.findByText('Harper version upgrade paused')).toBeTruthy();
			expect(screen.getByText('Our team paused it.')).toBeTruthy();
		});

		it('shows the plain state for another workflow’s row', async () => {
			customerSees({ id: 'wf-old', status: 'UNDONE' });
			renderNotice();
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(screen.getByText('Update in progress')).toBeTruthy();
		});

		it('falls back to the plain state on a central manager without the endpoint', async () => {
			customerSees(null);
			renderNotice();
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(screen.getByText('Update in progress')).toBeTruthy();
		});
	});

	describe('an upgrade that ended part way', () => {
		const ended = {
			id: 'wf-1',
			status: 'UNDONE',
			pause: null,
			message: 'Instance ins-2 did not come back after the update.',
		};
		beforeEach(() => {
			auth.canRead = false;
			location.pathname = '/org-1/clu-1/instances';
		});

		it('says what didn’t finish and points at the Version page', async () => {
			customerSees(ended, { heldBy: null });
			renderNotice(null);
			expect(await screen.findByText('The last Harper version upgrade didn’t finish')).toBeTruthy();
			expect(
				screen.getByText(
					/Instance eu-1.dc.example.dev didn’t finish updating. 1 of 2 instances is still behind 5.3.2./,
				),
			)
				.toBeTruthy();
			expect(screen.getByRole('link', { name: 'Run the upgrade again from Version' }).getAttribute('href'))
				.toBe('/org-1/clu-1/edit/version');
		});

		it('names no target when the lagging version is pinned to the organization', async () => {
			customerSees(ended, { heldBy: null, pinned: ['5.3.0'] });
			renderNotice(null);
			expect(await screen.findByText(/1 of 2 instances run a different version from the rest/)).toBeTruthy();
			expect(screen.getByRole('link', { name: 'Choose a version on the Version page' })).toBeTruthy();
		});

		it('names no target when the pinned versions can’t be read', async () => {
			customerSees(ended, { heldBy: null, pinned: null });
			renderNotice(null);
			expect(await screen.findByText(/1 of 2 instances run a different version from the rest/)).toBeTruthy();
		});

		it('keeps the pinned versions it read when a refresh of them fails', async () => {
			customerSees(ended, { heldBy: null });
			renderNotice(null);
			expect(await screen.findByText(/1 of 2 instances is still behind 5.3.2./)).toBeTruthy();

			customerSees(ended, { heldBy: null, pinned: null });
			await act(async () => {
				await client.refetchQueries({ queryKey: ['org-1', 'HarperVersions'] });
				// React Query notifies observers on a timer.
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(client.getQueryState(['org-1', 'HarperVersions'])?.status).toBe('error');

			expect(screen.getByText(/1 of 2 instances is still behind 5.3.2./)).toBeTruthy();
			expect(screen.getByRole('link', { name: 'Run the upgrade again from Version' })).toBeTruthy();
		});

		it('shows staff the same, since nothing holds the cluster', async () => {
			auth.canRead = true;
			customerSees(ended, { heldBy: null });
			renderNotice(null);
			expect(await screen.findByText('The last Harper version upgrade didn’t finish')).toBeTruthy();
		});

		it('leaves the link off on the Version page itself', async () => {
			location.pathname = '/org-1/clu-1/edit/version';
			customerSees(ended, { heldBy: null });
			renderNotice(null);
			expect(await screen.findByText('The last Harper version upgrade didn’t finish')).toBeTruthy();
			expect(screen.queryByRole('link')).toBeNull();
		});

		it('tells a user who can’t change the cluster who can', async () => {
			perms.update = false;
			customerSees(ended, { heldBy: null });
			renderNotice(null);
			expect(await screen.findByText(/Someone with permission to change this cluster can run it again/)).toBeTruthy();
			expect(screen.queryByRole('link')).toBeNull();
		});

		it('says nothing once the last upgrade succeeded', async () => {
			customerSees({ ...ended, status: 'SUCCEEDED' }, { heldBy: null });
			const { container } = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(container.textContent).toBe('');
		});

		it('says nothing about a cluster whose instances all run one version', async () => {
			customerSees(ended, { heldBy: null, clusterInstances: [instances[0], { ...instances[1], version: '5.3.2' }] });
			const { container } = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(container.textContent).toBe('');
		});
	});

	describe('a customer’s running update', () => {
		beforeEach(() => {
			auth.canRead = false;
		});

		it.each([
			['SCALE_CLUSTER', 'Cluster update in progress', /Plans and billing change once the new setup is serving/],
			['UPDATE_DOMAINS', 'Domain change in progress', /restart one at a time with the new domains/],
		])('names a %s job and what to expect', async (type, title, detail) => {
			customerSees({ type, status: 'RUNNING', pause: null, failedInstanceIds: [] });
			renderNotice();
			expect(await screen.findByText(title)).toBeTruthy();
			expect(screen.getByText(detail)).toBeTruthy();
		});
	});

	describe('a restart that moves traffic away first', () => {
		const restart = {
			type: 'DRAINED_CLUSTER_RESTART',
			status: 'RUNNING',
			pause: null,
			failedInstanceIds: [],
			message: null,
			batches: { total: 3, finished: 1 },
		};
		const members = [
			{ id: 'ins-1', name: 'atlas', status: 'DRAINING' },
			{ id: 'ins-2', name: 'birch', status: 'RUNNING' },
		];
		const clusterAnswers = (workflowId: string | null, workflow: object | null, extra: object = {}) =>
			mockedGet.mockImplementation(async (url: string) => {
				if (isCustomerRead(url)) {
					if (!workflow) { throw notFound(); }
					return { data: { ...stopped, ...restart, ...workflow } };
				}
				return { data: { id: 'clu-1', workflowId, instances: members, ...extra } };
			});
		beforeEach(() => {
			auth.canRead = false;
			perms.containerOps = true;
			window.localStorage.clear();
		});

		it('says how many groups are done and which instance traffic is leaving', async () => {
			clusterAnswers('wf-1', {});
			renderNotice();
			expect(await screen.findByText('Restart in progress')).toBeTruthy();
			expect(await screen.findByText(/Waiting for traffic to leave atlas\./)).toBeTruthy();
			expect(screen.getByText('1 of 3 groups done')).toBeTruthy();
			expect(screen.queryByText('Update in progress')).toBeNull();
			expect(screen.queryByRole('button')).toBeNull();
		});

		it('still says it is a restart when its workflow can’t be read', async () => {
			clusterAnswers('wf-1', null, { status: 'RESTARTING', restartStrategy: 'drained' });
			renderNotice();
			expect(await screen.findByText('Restart in progress')).toBeTruthy();
			expect(screen.queryByText(/groups done/)).toBeNull();
		});

		it('says only Harper support can continue a paused one, and how to reach them', async () => {
			clusterAnswers('wf-1', {
				status: 'PAUSED',
				pause: { reason: 'finalize-failed' },
				failedInstanceIds: ['ins-1'],
				message: 'Instance ins-1 did not come back in time after the restart.',
			});
			renderNotice();
			expect(await screen.findByText('Restart paused')).toBeTruthy();
			expect(await screen.findByText(/Instance atlas did not come back in time.*Only Harper support can continue it/))
				.toBeTruthy();
			expect(screen.getByRole('link', { name: 'Contact us' }).getAttribute('href')).toMatch(/^mailto:/);
		});

		it('says which instance an unfinished one failed on, and stays dismissed', async () => {
			clusterAnswers(null, {
				status: 'UNDONE',
				failedInstanceIds: ['ins-1'],
				message: 'Instance ins-1 did not come back in time after the restart.',
			});
			const first = renderNotice(null);
			expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
			expect(
				await screen.findByText(
					/Instance atlas did not come back.*back in the load balancer.*You can restart the cluster again/,
				),
			).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
			expect(first.container.textContent).toBe('');
			first.unmount();
			const again = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.filter(([url]) => isCustomerRead(url)).length).toBe(2));
			expect(again.container.textContent).toBe('');
		});

		it('tells someone who can’t restart the cluster who can', async () => {
			perms.containerOps = false;
			clusterAnswers(null, { status: 'UNDONE' });
			renderNotice(null);
			expect(await screen.findByText(/An organization administrator can restart the cluster again/)).toBeTruthy();
		});

		it('says it is still running until the cluster is let go, whatever the workflow says', async () => {
			clusterAnswers('wf-1', { status: 'UNDONE', batches: { total: 3, finished: 1 } });
			renderNotice();
			expect(await screen.findByText('1 of 3 groups done')).toBeTruthy();
			expect(screen.getByText('Restart in progress')).toBeTruthy();
			expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
		});

		it('says nothing about one another cluster finished before this page came to it', async () => {
			clusterAnswers('wf-1', {});
			const view = renderNotice();
			await screen.findByText('Restart in progress');
			mockedGet.mockImplementation(async (url: string) =>
				url === '/Cluster/clu-2/workflow'
					? { data: { ...stopped, ...restart, id: 'wf-old', status: 'SUCCEEDED' } }
					: { data: { id: 'clu-2', workflowId: null, instances: [] } }
			);
			view.rerender(
				<QueryClientProvider client={client}>
					<ClusterWorkflowNotice clusterId="clu-2" workflowId={null} />
				</QueryClientProvider>,
			);
			await waitFor(() => expect(client.getQueryState(['cluster-workflow', 'clu-2', ''])?.status).toBe('success'));
			await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
			expect(view.container.textContent).toBe('');
		});

		it('tries again when the one read after it ended fails', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			clusterAnswers('wf-1', {});
			const view = renderNotice();
			await screen.findByText('Restart in progress');
			let failed = false;
			clusterAnswers(null, { status: 'SUCCEEDED' });
			const answer = mockedGet.getMockImplementation()!;
			mockedGet.mockImplementation(async (url: string) => {
				if (isCustomerRead(url) && !failed) {
					failed = true;
					throw new AxiosError('Request failed with status code 502');
				}
				return answer(url as never);
			});
			view.rerender(noticeTree(null));
			await vi.waitFor(() => expect(failed).toBe(true));
			await act(() => vi.advanceTimersByTimeAsync(10_000));
			expect(await screen.findByText('Restart finished')).toBeTruthy();
			vi.useRealTimers();
		});

		it('reads once on a page that watched nothing, even when that fails', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			clusterAnswers(null, {});
			const answer = mockedGet.getMockImplementation()!;
			mockedGet.mockImplementation(async (url: string) => {
				if (isCustomerRead(url)) { throw new AxiosError('Network Error'); }
				return answer(url as never);
			});
			renderNotice(null);
			const reads = () => mockedGet.mock.calls.filter(([url]) => isCustomerRead(url)).length;
			await vi.waitFor(() => expect(reads()).toBe(1));
			await act(() => vi.advanceTimersByTimeAsync(30_000));
			expect(reads()).toBe(1);
			vi.useRealTimers();
		});

		it('does not report an earlier one while the read of the one that just ended is out', async () => {
			clusterAnswers('wf-1', {});
			client = new QueryClient();
			client.setQueryData(['cluster-workflow', 'clu-1', ''], { ...stopped, ...restart, id: 'wf-0', status: 'UNDONE' }, {
				updatedAt: Date.now() - 1000,
			});
			const view = render(noticeTree());
			await screen.findByText('Restart in progress');
			mockedGet.mockImplementation((url: string) =>
				isCustomerRead(url)
					? new Promise(() => {})
					: Promise.resolve({ data: { id: 'clu-1', workflowId: null, instances: members } })
			);
			view.rerender(noticeTree(null));
			await waitFor(() => expect(mockedGet.mock.calls.filter(([url]) => isCustomerRead(url)).length).toBe(2));
			expect(view.container.textContent).toBe('');
		});

		it('says it finished to a page that watched it, and nothing to one opened later', async () => {
			clusterAnswers('wf-1', {});
			const view = renderNotice();
			await screen.findByText('Restart in progress');
			clusterAnswers(null, { status: 'SUCCEEDED' });
			view.rerender(noticeTree(null));
			expect(await screen.findByText('Restart finished')).toBeTruthy();
			view.unmount();

			const later = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.filter(([url]) => isCustomerRead(url)).length).toBe(3));
			await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
			expect(later.container.textContent).toBe('');
		});
	});

	describe('a cluster update that was undone', () => {
		const undone = { type: 'SCALE_CLUSTER', status: 'UNDONE', pause: null, failedInstanceIds: [], message: null };
		const running = [instances[0], { ...instances[1], status: 'RUNNING', version: '5.3.2' }];
		beforeEach(() => {
			auth.canRead = false;
			location.pathname = '/org-1/clu-1/instances';
			window.localStorage.clear();
		});

		it('says the cluster is unchanged and nothing was charged', async () => {
			customerSees(undone, { heldBy: null, clusterInstances: running });
			renderNotice(null);
			expect(await screen.findByText('The last cluster update didn’t complete')).toBeTruthy();
			expect(screen.getByText(/on the plans it had, and nothing was charged/)).toBeTruthy();
		});

		it('stays dismissed for that update, and shows again for a later one', async () => {
			customerSees(undone, { heldBy: null, clusterInstances: running });
			const first = renderNotice(null);
			fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
			expect(first.container.textContent).toBe('');
			first.unmount();

			const again = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.filter(([url]) => isCustomerRead(url)).length).toBe(2));
			expect(again.container.textContent).toBe('');
			again.unmount();

			customerSees({ ...undone, id: 'wf-2' }, { heldBy: null, clusterInstances: running });
			renderNotice(null);
			expect(await screen.findByText('The last cluster update didn’t complete')).toBeTruthy();
		});

		it('does not report an earlier undone update when a later one releases the cluster', async () => {
			customerSees(undone, { heldBy: null, clusterInstances: running });
			const view = renderNotice(null);
			await screen.findByText('The last cluster update didn’t complete');

			customerSees({ ...undone, id: 'wf-2', status: 'RUNNING' }, { heldBy: 'wf-2', clusterInstances: running });
			view.rerender(noticeTree('wf-2'));
			await screen.findByText('Cluster update in progress');

			let answer: (value: unknown) => void = () => {};
			mockedGet.mockImplementation((url: string) =>
				isCustomerRead(url)
					? new Promise((resolve) => (answer = resolve))
					: Promise.resolve({ data: { id: 'clu-1', workflowId: null, instances: running } })
			);
			view.rerender(noticeTree(null));
			await waitFor(() => expect(screen.queryByText('Cluster update in progress')).toBeNull());
			expect(screen.queryByText('The last cluster update didn’t complete')).toBeNull();

			answer({ data: { ...stopped, ...undone, id: 'wf-2', status: 'SUCCEEDED' } });
			await waitFor(() => expect(mockedGet.mock.calls.filter(([url]) => isCustomerRead(url)).length).toBe(3));
			expect(screen.queryByText('The last cluster update didn’t complete')).toBeNull();
		});

		it('keeps one cluster’s dismissal when another cluster’s update is dismissed', async () => {
			window.localStorage.setItem('studio.dismissedClusterUpdate.clu-2', 'wf-7');
			customerSees(undone, { heldBy: null, clusterInstances: running });
			const first = renderNotice(null);
			fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
			first.unmount();
			expect(window.localStorage.getItem('studio.dismissedClusterUpdate.clu-2')).toBe('wf-7');
			expect(window.localStorage.getItem('studio.dismissedClusterUpdate.clu-1')).toBe('wf-1');
		});

		it('reads the dismissal of the cluster it is showing, not of the one it mounted with', async () => {
			window.localStorage.setItem('studio.dismissedClusterUpdate.clu-1', 'wf-1');
			customerSees(undone, { heldBy: null, clusterInstances: running });
			const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
			const view = render(
				<QueryClientProvider client={client}>
					<ClusterWorkflowNotice workflowId={null} />
				</QueryClientProvider>,
			);
			view.rerender(
				<QueryClientProvider client={client}>
					<ClusterWorkflowNotice clusterId="clu-1" workflowId={null} />
				</QueryClientProvider>,
			);
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			await act(async () => {});
			expect(view.container.textContent).toBe('');
		});

		it('leaves it to the Scaling page while that is open', async () => {
			location.pathname = '/org-1/clu-1/scaling';
			customerSees(undone, { heldBy: null, clusterInstances: running });
			const { container } = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(container.textContent).toBe('');
		});

		it.each(['ABANDONED', 'SUCCEEDED'])('says nothing for one that ended %s', async (status) => {
			customerSees({ ...undone, status }, { heldBy: null, clusterInstances: running });
			const { container } = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(container.textContent).toBe('');
		});
	});

	describe('a domain change that missed an instance', () => {
		const missed = { type: 'UPDATE_DOMAINS', status: 'UNDONE', pause: null, failedInstanceIds: ['ins-2'] };
		const sameVersion = [instances[0], { ...instances[1], version: '5.3.2' }];
		beforeEach(() => {
			auth.canRead = false;
			perms.update = true;
			resend.mutate.mockReset();
			resend.error = null;
		});

		it('names the instance and sends the same domain list again on request', async () => {
			customerSees(missed, { heldBy: null, clusterInstances: sameVersion });
			renderNotice(null);
			expect(await screen.findByText('The last domain change didn’t reach every instance')).toBeTruthy();
			expect(screen.getByText(/Instance eu-1.dc.example.dev didn’t finish updating/)).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Send the domain change again' }));
			expect(resend.mutate).toHaveBeenCalledWith({
				clusterId: 'clu-1',
				organizationId: 'org-1',
				repairInstanceIds: ['ins-2'],
			});
		});

		it('tells a user who can’t change the cluster who can', async () => {
			perms.update = false;
			customerSees(missed, { heldBy: null, clusterInstances: sameVersion });
			renderNotice(null);
			expect(await screen.findByText(/Someone with permission to change this cluster can send it again/)).toBeTruthy();
			expect(screen.queryByRole('button')).toBeNull();
		});

		it('says why a re-send failed in the shared wording, which covers an outcome that is unknown', async () => {
			resend.error = new Error('This cluster is UPDATING.');
			customerSees(missed, { heldBy: null, clusterInstances: sameVersion });
			renderNotice(null);
			expect(await screen.findByText('described: This cluster is UPDATING.')).toBeTruthy();
		});

		it('clears once the instance it missed is running again', async () => {
			customerSees(missed, {
				heldBy: null,
				clusterInstances: [instances[0], { ...instances[1], status: 'RUNNING', version: '5.3.2' }],
			});
			const { container } = renderNotice(null);
			await waitFor(() => expect(mockedGet.mock.calls.some(([url]) => isCustomerRead(url))).toBe(true));
			expect(container.textContent).toBe('');
		});
	});
});
