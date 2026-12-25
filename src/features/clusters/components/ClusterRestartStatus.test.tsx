/** @vitest-environment jsdom */
import type { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterRestartStatus } from './ClusterRestartStatus';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/hooks/usePermissions', () => ({ useContainerOpsPermission: () => true }));

const listed = (extra: Partial<Cluster>): Cluster =>
	({ id: 'clu-1', name: 'Production', organizationId: 'org-1', status: 'RUNNING', ...extra }) as Cluster;
const restarting = listed({ status: 'RESTARTING', restartStrategy: 'drained', workflowId: 'wf-1' });

const rested = listed({ restartStrategy: null, workflowId: null });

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
		['was repaired after one', { status: 'RUNNING', restartStrategy: 'drained', workflowId: null }],
		['was deleted after one', { status: 'TERMINATED', restartStrategy: 'drained', workflowId: null }],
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
		view.rerender(tree(rested));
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
		view.rerender(tree(rested));
		await waitFor(() => expect(reads()).toBe(2));
		expect(view.container.textContent).toBe('');
		answer({ data: undone });
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
	});

	it('says so on a later visit while the cluster is still left part way, until dismissed', async () => {
		workflow = undone;
		const view = render(tree(listed({ status: 'PARTIAL', restartStrategy: 'drained', workflowId: null })));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(view.container.textContent).toBe('');
		get.mockClear();
		await act(() => client.invalidateQueries());
		expect(get.mock.calls.map(([url]) => url)).toEqual(['/Cluster/clu-1/workflow']);
	});

	it('keeps reporting one it watched after the cluster is repaired, until dismissed', async () => {
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		workflow = undone;
		view.rerender(tree(listed({ status: 'PARTIAL', restartStrategy: 'drained', workflowId: null })));
		await screen.findByText('The last restart didn’t finish');
		view.rerender(tree(listed({ status: 'RUNNING', restartStrategy: 'drained', workflowId: null })));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(view.container.textContent).toBe('');
	});

	it('reads no stored dismissal for a cluster it isn’t following', () => {
		const read = vi.spyOn(Storage.prototype, 'getItem');
		render(tree(rested));
		expect(read).not.toHaveBeenCalled();
		read.mockRestore();
	});

	it('says one it watched finished, and reads nothing more once that is dismissed', async () => {
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		workflow = { ...run, status: 'SUCCEEDED' };
		view.rerender(tree(rested));
		expect(await screen.findByText('Restart finished')).toBeTruthy();
		expect(screen.queryByText(/groups done/)).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(view.container.textContent).toBe('');
		const before = get.mock.calls.length;
		await act(() => client.invalidateQueries());
		expect(get).toHaveBeenCalledTimes(before);
	});

	it('still says how it ended after an outage longer than one read', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		const answer = get.getMockImplementation()!;
		workflow = undone;
		get.mockImplementation(async () => {
			throw new AxiosError('Network Error');
		});
		view.rerender(tree(rested));
		await vi.waitFor(() => expect(reads()).toBe(2));
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect(reads()).toBe(4);
		get.mockImplementation(answer);
		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
		vi.useRealTimers();
	});

	it.each([
		['still shown', false],
		['dismissed', true],
	])('reports a later one that ran and stopped unseen, with the watched one %s', async (_which, dismissed) => {
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		workflow = { ...run, status: 'SUCCEEDED' };
		view.rerender(tree(rested));
		await screen.findByText('Restart finished');
		if (dismissed) { fireEvent.click(screen.getByRole('button', { name: 'Dismiss' })); }
		workflow = { ...undone, id: 'wf-2' };
		view.rerender(tree(listed({ status: 'PARTIAL', restartStrategy: 'drained', workflowId: null })));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
	});

	it('drops the result once another job takes the cluster', async () => {
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		workflow = undone;
		view.rerender(tree(rested));
		await screen.findByText('The last restart didn’t finish');
		view.rerender(tree(listed({ status: 'RESTARTING', restartStrategy: 'rolling', workflowId: 'wf-2' })));
		expect(view.container.textContent).toBe('');
		const before = get.mock.calls.length;
		view.rerender(tree(rested));
		expect(view.container.textContent).toBe('');
		expect(get).toHaveBeenCalledTimes(before);
	});

	it('says nothing on a later visit about one that finished, or about another job, and reads no instances', async () => {
		for (const last of [{ ...run, status: 'SUCCEEDED' }, { ...undone, type: 'UPDATE_HARPER_VERSION' }]) {
			client = new QueryClient();
			get.mockClear();
			workflow = last;
			const view = render(tree(listed({ status: 'PARTIAL', restartStrategy: 'drained' })));
			await waitFor(() => expect(client.getQueryState(['cluster-workflow', 'clu-1', ''])?.status).toBe('success'));
			expect(view.container.textContent).toBe('');
			expect(get.mock.calls.map(([url]) => url)).toEqual(['/Cluster/clu-1/workflow']);
			view.unmount();
		}
	});

	it('says it is still running until the cluster is let go, whatever the workflow says', async () => {
		workflow = { ...undone, batches: { total: 3, finished: 1 } };
		render(tree(restarting));
		expect(await screen.findByText('1 of 3 groups done')).toBeTruthy();
		expect(screen.getByText('Restart in progress')).toBeTruthy();
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('asks again when the first answer after it ended still says it runs', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const view = render(tree(restarting));
		await screen.findByText('2 of 3 groups done');
		view.rerender(tree(rested));
		await vi.waitFor(() => expect(reads()).toBe(2));
		expect(view.container.textContent).toBe('');
		workflow = undone;
		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(await screen.findByText('The last restart didn’t finish')).toBeTruthy();
		vi.useRealTimers();
	});
});
