/** @vitest-environment jsdom */
import type { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterRestartStatus } from './ClusterRestartStatus';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/hooks/usePermissions', () => ({ useContainerOpsPermission: () => true }));

const listed = (extra: Partial<Cluster>): Cluster =>
	({ id: 'clu-1', name: 'Production', organizationId: 'org-1', status: 'RUNNING', ...extra }) as Cluster;
const restarting = listed({ status: 'RESTARTING', restartStrategy: 'drained', workflowId: 'wf-1' });

const run = {
	id: 'wf-1',
	type: 'DRAINED_CLUSTER_RESTART',
	status: 'RUNNING',
	failedInstanceIds: [],
	batches: { total: 3, finished: 2 },
};
const undone = { ...run, status: 'UNDONE', message: 'Instance ins-1 did not finish the restart.' };
let workflow: object = run;
const reads = () => get.mock.calls.filter(([url]) => url === '/Cluster/clu-1/workflow').length;

let client = new QueryClient();
const tree = (cluster: Cluster) => (
	<QueryClientProvider client={client}>
		<ClusterRestartStatus cluster={cluster} />
	</QueryClientProvider>
);

describe(ClusterRestartStatus, () => {
	beforeEach(() => {
		client = new QueryClient();
		window.localStorage.clear();
		workflow = run;
		get.mockReset();
		get.mockImplementation(async (url: string) =>
			url.endsWith('/workflow')
				? { data: workflow }
				: { data: { id: 'clu-1', instances: [{ id: 'ins-1', name: 'atlas', status: 'RESTARTING' }] } }
		);
	});
	afterEach(cleanup);

	it.each([
		['is running', { status: 'RUNNING' }],
		['restarts one at a time', { status: 'RESTARTING', restartStrategy: 'rolling', workflowId: 'wf-1' }],
		['is being updated', { status: 'UPDATING', restartStrategy: 'drained', workflowId: 'wf-2' }],
	])('reads nothing for a cluster that %s', (_which, state) => {
		const { container } = render(tree(listed(state)));
		expect(container.textContent).toBe('');
		expect(get).not.toHaveBeenCalled();
	});

	it('shows how far the restart is', async () => {
		render(tree(restarting));
		expect(screen.getByText('Restart in progress')).toBeTruthy();
		expect(await screen.findByText('2 of 3 groups done')).toBeTruthy();
		expect(await screen.findByText(/Restarting atlas\./)).toBeTruthy();
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('ignores a workflow that isn’t the one holding the cluster', async () => {
		workflow = { ...undone, id: 'wf-0' };
		render(tree(restarting));
		await waitFor(() => expect(client.getQueryState(['cluster-workflow', 'clu-1', 'wf-1'])?.status).toBe('success'));
		expect(await screen.findByText(/Restarting atlas\./)).toBeTruthy();
		expect(screen.queryByText(/groups done/)).toBeNull();
		expect(screen.queryByText(/didn’t finish/)).toBeNull();
	});

	it('says why one it watched ended early, though every instance runs again, until dismissed', async () => {
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		workflow = undone;
		view.rerender(tree(listed({ restartStrategy: null, workflowId: null })));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
		expect(await screen.findByText(/Instance atlas did not finish the restart/)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(view.container.textContent).toBe('');
	});

	it('says nothing about an earlier one while the read of the one it watched is out', async () => {
		client.setQueryData(['cluster-workflow', 'clu-1', ''], { ...undone, id: 'wf-0' });
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		let answer: (value: unknown) => void = () => {};
		get.mockImplementation((url: string) =>
			url.endsWith('/workflow')
				? new Promise((resolve) => (answer = resolve))
				: Promise.resolve({ data: { id: 'clu-1' } })
		);
		view.rerender(tree(listed({ restartStrategy: null, workflowId: null })));
		await waitFor(() => expect(reads()).toBe(2));
		expect(view.container.textContent).toBe('');
		answer({ data: undone });
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
	});

	it('says so on a later visit while the cluster is still left part way', async () => {
		workflow = undone;
		render(tree(listed({ status: 'PARTIAL', restartStrategy: 'drained', workflowId: null })));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
	});

	it('goes quiet when it finishes, and when another job was the cluster’s last', async () => {
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		workflow = { ...run, status: 'SUCCEEDED' };
		view.rerender(tree(listed({ restartStrategy: null, workflowId: null })));
		await waitFor(() => expect(client.getQueryState(['cluster-workflow', 'clu-1', ''])?.status).toBe('success'));
		expect(view.container.textContent).toBe('');
		view.unmount();

		client = new QueryClient();
		workflow = { ...undone, type: 'UPDATE_HARPER_VERSION' };
		const other = render(tree(listed({ status: 'PARTIAL', restartStrategy: 'drained' })));
		await waitFor(() => expect(client.getQueryState(['cluster-workflow', 'clu-1', ''])?.status).toBe('success'));
		expect(other.container.textContent).toBe('');
		expect(reads()).toBe(3);
	});
});
