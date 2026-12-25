/**
 * @vitest-environment jsdom
 */
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { RestartUnconfirmedError } from '@/integrations/api/instance/status/restartUnconfirmed';
import { describeUnansweredWrites, OUTCOME_UNKNOWN_TITLE } from '@/integrations/api/unansweredWrite';
import {
	forgetActivities,
	getActivities,
	LOST_TRACK_DETAIL,
	requestCancel,
	subscribeToActivityEvents,
} from '@/lib/activity/activityStore';
import { getRestartState, resetRestartTracker } from '@/lib/restart/restartTracker';
import * as restartTracker from '@/lib/restart/restartTracker';
import { clearSessionStorage } from '@/lib/storage/clearSessionStorage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ clusterId: 'clu-1' }),
}));
vi.mock('@/config/getInstanceClient', () => ({
	getInstanceClient: vi.fn(({ id }: { id: string }) => ({ target: id })),
}));
vi.mock('@/features/auth/store/authStore', () => ({
	authStore: { checkForFabricConnect: () => false },
}));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfo: vi.fn(),
	getClusterInfoQueryOptions: (id: string) => ({ queryKey: [id] }),
}));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo: vi.fn() }));
vi.mock('@/integrations/api/instance/status/restartInstance', () => ({
	RESTART_MARK_TTL_MS: 600_000,
	restartInstance: vi.fn(),
	waitUntilAnsweringAfterRestart: vi.fn(),
}));
vi.mock('@/lib/sleep', () => ({ sleep: vi.fn(() => Promise.resolve()) }));

import { getInstanceClient } from '@/config/getInstanceClient';
import { getClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { getInstanceUserInfo } from '@/integrations/api/instance/status/getInstanceUserInfo';
import { restartInstance, waitUntilAnsweringAfterRestart } from '@/integrations/api/instance/status/restartInstance';
import { sleep } from '@/lib/sleep';
import { useRestartClusterClick } from './useRestartClusterClick';

function instance(id: string, overrides: Partial<Instance> = {}): Instance {
	return {
		id,
		status: 'RUNNING',
		instanceFqdn: `${id}.example.com`,
		operationsApiPort: 9925,
		operationsApiSecure: true,
		...overrides,
	} as Instance;
}

function targetOf(client: AxiosInstance): string {
	return (client as unknown as { target: string }).target;
}

let restarted: string[] = [];
let details: string[] = [];
let stopListening = () => {};

function renderRestart(onRestartedSuccessfully?: () => void) {
	const queryClient = new QueryClient();
	queryClient.setQueryData(['clu-1'], { id: 'clu-1', name: 'Production' });
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(() => useRestartClusterClick({ onRestartedSuccessfully }), { wrapper });
}

async function clickRestart(onRestartedSuccessfully?: () => void) {
	const { result } = renderRestart(onRestartedSuccessfully);
	await act(async () => {
		await (result.current.onRestartClick() as unknown as Promise<void>);
	});
	return result;
}

beforeEach(() => {
	restarted = [];
	details = [];
	resetRestartTracker();
	stopListening = subscribeToActivityEvents((event) => {
		if (event.type === 'progressed') {
			details.push(event.activity.detail!);
		}
	});
	vi.mocked(getInstanceUserInfo).mockResolvedValue({} as never);
	vi.mocked(waitUntilAnsweringAfterRestart).mockResolvedValue(undefined);
	vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
		restarted.push(targetOf(instanceClient));
		return { message: 'ok' };
	});
});

afterEach(() => {
	stopListening();
	forgetActivities();
	vi.clearAllMocks();
});

describe('useRestartClusterClick', () => {
	it('restarts only the RUNNING instances, last first, and reports the one it could not restart', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{
				id: 'clu-1',
				instances: [instance('ins-a'), instance('ins-b', { status: 'STOPPED' }), instance('ins-c')],
			} as Cluster,
		);

		const result = await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-a']);
		expect(result.current.isRestartPending).toBe(false);
		expect(outcome()).toEqual({
			state: 'failed',
			label: 'Not fully restarted',
			detail: 'Only 2 "RUNNING" instances were restarted of 3 instances.',
		});
	});

	it('reports success once every instance restarted', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue({ id: 'clu-1', instances: [instance('ins-a')] } as Cluster);

		await clickRestart();

		expect(restarted).toEqual(['ins-a']);
		expect(getActivities()).toHaveLength(1);
		expect(getActivities()[0].title).toBe('Restarting Production');
		expect(outcome()).toEqual({ state: 'succeeded', label: undefined, detail: '1 instance restarted.' });
		expect(getRestartState('clu-1')).toBeUndefined();
	});

	it('does not restart an instance when Cancel is clicked while it is being checked', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster,
		);
		vi.mocked(getInstanceUserInfo).mockImplementation(async () => {
			cancel();
			return {} as never;
		});

		await clickRestart();

		expect(restartInstance).not.toHaveBeenCalled();
		expect(outcome()).toEqual({
			state: 'cancelled',
			label: undefined,
			detail: '0 of 2 instances restarted. 2 instances were left alone.',
		});
	});

	it('says the RUNNING instances failed to restart, not that none were RUNNING', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster,
		);
		vi.mocked(restartInstance).mockRejectedValue(new Error('did not come back'));

		await clickRestart();

		expect(outcome()).toEqual({
			state: 'failed',
			label: undefined,
			detail: 'Only 0 "RUNNING" instances were restarted of 2 instances.',
		});
	});

	it('counts a member whose restart got no verdict apart from one that failed', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster,
		);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			if (targetOf(instanceClient) === 'ins-b') {
				throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
					method: 'post',
					data: '{"operation":"restart"}',
				} as InternalAxiosRequestConfig);
			}
			restarted.push(targetOf(instanceClient));
			return { message: 'ok' };
		});

		await clickRestart();

		expect(restarted).toEqual(['ins-a']);
		expect(details).toContain('Could not confirm instance 1 of 2. Waiting for it to answer.');
		expect(outcome()).toEqual({
			state: 'unknown',
			label: OUTCOME_UNKNOWN_TITLE,
			detail: 'Only 1 "RUNNING" instance was confirmed restarted of 2 instances. '
				+ describeUnansweredWrites(1),
		});
	});

	it('reports a cluster with no instances as a failure, not a success', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue({ id: 'clu-1', instances: [] } as unknown as Cluster);

		await clickRestart();

		expect(outcome()).toEqual({
			state: 'failed',
			label: undefined,
			detail: 'No instances were found within the cluster to restart.',
		});
	});

	it('reports progress, one instance at a time', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster,
		);
		const progress: unknown[] = [];
		vi.mocked(restartInstance).mockImplementation(async () => {
			progress.push(getActivities()[0].progress);
			return { message: 'ok' };
		});

		await clickRestart();

		expect(progress).toEqual([{ done: 0, total: 2 }, { done: 1, total: 2 }]);
		expect(details).toEqual(['Restarting instance 1 of 2.', 'Restarting instance 2 of 2.']);
	});

	it('says every instance restarted when Cancel lands during the last one', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue({ id: 'clu-1', instances: [instance('ins-a')] } as Cluster);
		vi.mocked(restartInstance).mockImplementation(async () => {
			cancel();
			return { message: 'ok' };
		});

		await clickRestart();

		expect(outcome().state).toBe('succeeded');
	});

	it('does not leave the activity running when something unexpected is thrown', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue({ id: 'clu-1', instances: [instance('ins-a')] } as Cluster);
		const thrown = new Error('tracker broke');
		vi.spyOn(restartTracker, 'markRestarting').mockImplementationOnce(() => {
			throw thrown;
		});
		const { result } = renderRestart();

		await act(async () => {
			await expect(result.current.onRestartClick() as unknown as Promise<void>).rejects.toBe(thrown);
		});

		expect(outcome()).toEqual({ state: 'unknown', label: undefined, detail: LOST_TRACK_DETAIL });
		expect(result.current.isRestartPending).toBe(false);
	});

	it('restarts no other instance once the person signs out', async () => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster,
		);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			restarted.push(targetOf(instanceClient));
			clearSessionStorage();
			return { message: 'ok' };
		});

		await clickRestart();

		expect(restarted).toEqual(['ins-b']);
		expect(getActivities()).toEqual([]);
	});

	describe('when the cluster cannot be loaded', () => {
		it.each([
			['the cluster fetch rejects', () => vi.mocked(getClusterInfo).mockRejectedValue(new Error('503'))],
			['an instance client cannot be built', () => {
				vi.mocked(getClusterInfo).mockResolvedValue({ id: 'clu-1', instances: [instance('ins-a')] } as Cluster);
				vi.mocked(getInstanceClient).mockImplementationOnce(() => {
					throw new TypeError('Invalid URL');
				});
			}],
		])('when %s, it says so, restarts nothing, and stops pending', async (_label, arrange) => {
			arrange();

			const result = await clickRestart();

			expect(restartInstance).not.toHaveBeenCalled();
			expect(result.current.isRestartPending).toBe(false);
			expect(getRestartState('clu-1')).toBeUndefined();
			expect(getActivities()).toHaveLength(1);
			expect(outcome()).toEqual({
				state: 'failed',
				label: undefined,
				detail: "Could not load the cluster's instances, so nothing was restarted.",
			});
		});
	});
});

function cancel() {
	requestCancel(getActivities()[0].id);
}

function answeredWith(status: number) {
	const config = { method: 'post', data: { operation: 'restart' } } as never;
	const code = status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST;
	return new AxiosError(`Request failed with status code ${status}`, code, config, undefined, {
		status,
		statusText: '',
		data: status === 504 ? 'Proxied operation timed out after 30s on instance ins-b' : { error: 'Not allowed' },
		headers: {},
		config,
	});
}

function refused() {
	return answeredWith(403);
}

function notBackYet() {
	return new RestartUnconfirmedError(new AxiosError('timeout of 3000ms exceeded', AxiosError.ECONNABORTED));
}

function restartsEndingIn(outcomes: Record<string, Error | Promise<void>>) {
	vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
		const target = targetOf(instanceClient);
		restarted.push(target);
		const outcome = outcomes[target];
		if (outcome instanceof RestartUnconfirmedError) {
			onSlowToReturn?.();
		}
		if (outcome instanceof Error) {
			throw outcome;
		}
		if (outcome) {
			onSlowToReturn?.();
			await outcome;
		}
		return { message: 'Restarting Harper. This may take up to 60 seconds.' };
	});
}

function outcome() {
	const { state, label, detail } = getActivities()[0];
	return { state, label, detail };
}

describe('useRestartClusterClick, for a member whose restart got no answer', () => {
	beforeEach(() => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b'), instance('ins-c')] } as Cluster,
		);
	});

	it('holds it down, and waits for it to answer, before restarting the next member', async () => {
		let answer: (() => void) | undefined;
		vi.mocked(waitUntilAnsweringAfterRestart).mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
		restartsEndingIn({ 'ins-b': answeredWith(504) });
		const { result } = renderRestart();

		let click: Promise<void> | undefined;
		act(() => {
			click = result.current.onRestartClick() as unknown as Promise<void>;
		});
		await vi.waitFor(() => expect(waitUntilAnsweringAfterRestart).toHaveBeenCalledTimes(1));

		expect(targetOf(vi.mocked(waitUntilAnsweringAfterRestart).mock.calls[0][0].instanceClient)).toBe('ins-b');
		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(getRestartState('ins-b')?.reach).toBe('down');

		await act(async () => {
			answer!();
			await click;
		});

		expect(restarted).toEqual(['ins-c', 'ins-b', 'ins-a']);
		expect(getRestartState('ins-b')).toBeUndefined();
		expect(outcome()).toMatchObject({ state: 'unknown', label: OUTCOME_UNKNOWN_TITLE });
	});

	it('does not wait on a member that refused the restart', async () => {
		restartsEndingIn({ 'ins-b': answeredWith(403) });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b', 'ins-a']);
		expect(waitUntilAnsweringAfterRestart).not.toHaveBeenCalled();
		expect(outcome().state).toBe('failed');
	});

	it('stops there when Studio cannot confirm it came back either, rather than restart the next member', async () => {
		vi.mocked(waitUntilAnsweringAfterRestart).mockRejectedValueOnce(new Error('timeout of 3000ms exceeded'));
		restartsEndingIn({ 'ins-b': answeredWith(504) });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(getRestartState('ins-b')).toBeUndefined();
		expect(outcome()).toEqual({
			state: 'unknown',
			label: OUTCOME_UNKNOWN_TITLE,
			detail: 'Only 1 "RUNNING" instance was confirmed restarted of 3 instances. '
				+ `${describeUnansweredWrites(1)} `
				+ "Studio couldn't confirm it came back either, so it may still be starting. "
				+ '1 other instance was not restarted, to keep the cluster available. '
				+ 'Check its status before you restart it again.',
		});
	});

	it('names the members a Cancel left alone, beside the warning, when Cancel lands while waiting on it', async () => {
		vi.mocked(waitUntilAnsweringAfterRestart).mockImplementationOnce(async () => cancel());
		restartsEndingIn({ 'ins-b': answeredWith(504) });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(outcome()).toEqual({
			state: 'unknown',
			label: OUTCOME_UNKNOWN_TITLE,
			detail: 'Only 1 "RUNNING" instance was confirmed restarted of 3 instances. '
				+ `${describeUnansweredWrites(1)} `
				+ '1 other instance was not restarted: Cancel stopped it there.',
		});
	});
});

describe('useRestartClusterClick, for a member that accepted the restart but was never confirmed back', () => {
	beforeEach(() => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b'), instance('ins-c')] } as Cluster,
		);
	});

	it('stops there rather than restart another member, and never says the cluster failed', async () => {
		restartsEndingIn({ 'ins-b': notBackYet() });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(details).toContain("Waiting for instance 2 of 3. It accepted the restart but isn't back yet.");
		expect(outcome()).toEqual({
			state: 'unknown',
			label: 'Not back yet',
			detail: 'Only 1 "RUNNING" instance was confirmed restarted of 3 instances. '
				+ "1 instance accepted the restart but couldn't be confirmed back, so it may still be starting. "
				+ '1 other instance was not restarted, to keep the cluster available. '
				+ 'Check its status before you restart it again.',
		});
		expect(getRestartState('ins-b')).toBeUndefined();
		expect(getRestartState('clu-1')).toBeUndefined();
	});

	it('names no members left alone when the last one is the one not back', async () => {
		restartsEndingIn({ 'ins-a': notBackYet() });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b', 'ins-a']);
		expect(outcome().detail).toBe(
			'Only 2 "RUNNING" instances were confirmed restarted of 3 instances. '
				+ "1 instance accepted the restart but couldn't be confirmed back, so it may still be starting. "
				+ 'Check its status before you restart it again.',
		);
	});

	it('goes on to the next member once a slow one answers, holding it down until then', async () => {
		let answer: (() => void) | undefined;
		restartsEndingIn({ 'ins-b': new Promise<void>((resolve) => (answer = resolve)) });
		const { result } = renderRestart();

		let click: Promise<void> | undefined;
		act(() => {
			click = result.current.onRestartClick() as unknown as Promise<void>;
		});
		await vi.waitFor(() => expect(restarted).toEqual(['ins-c', 'ins-b']));

		expect(getRestartState('ins-b')?.reach).toBe('down');
		const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
		expect(getRestartState('ins-b')?.reach).toBe('down');
		expect(getRestartState('clu-1')).toBeDefined();
		clock.mockRestore();

		await act(async () => {
			answer!();
			await click;
		});

		expect(restarted).toEqual(['ins-c', 'ins-b', 'ins-a']);
		expect(outcome().state).toBe('succeeded');
		expect(getRestartState('ins-b')).toBeUndefined();
	});

	it('still carries on past a member that refused, and says it failed', async () => {
		restartsEndingIn({ 'ins-b': refused() });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b', 'ins-a']);
		expect(details).toContain('Failed to restart instance 2 of 3. Carrying on in a moment.');
		expect(outcome().state).toBe('failed');
		expect(outcome().detail).toContain('Only 2 "RUNNING" instances were restarted');
	});

	it('names a member that refused alongside the one not back', async () => {
		restartsEndingIn({ 'ins-c': refused(), 'ins-b': notBackYet() });

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(outcome()).toEqual({
			state: 'unknown',
			label: 'Not back yet',
			detail: 'Only 0 "RUNNING" instances were confirmed restarted of 3 instances. '
				+ '1 instance failed to restart. '
				+ "1 instance accepted the restart but couldn't be confirmed back, so it may still be starting. "
				+ '1 other instance was not restarted, to keep the cluster available. '
				+ 'Check its status before you restart it again.',
		});
	});

	it('still says it is not back yet when Cancel is clicked while waiting on it', async () => {
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
			restarted.push(targetOf(instanceClient));
			if (targetOf(instanceClient) === 'ins-b') {
				onSlowToReturn?.();
				cancel();
				throw notBackYet();
			}
			return { message: 'Restarting Harper. This may take up to 60 seconds.' };
		});

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(outcome()).toMatchObject({ state: 'unknown', label: 'Not back yet' });
	});

	it('says no other instance will be restarted while it still waits, once Cancel was clicked', async () => {
		const offered: unknown[] = [];
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
			restarted.push(targetOf(instanceClient));
			if (targetOf(instanceClient) === 'ins-b') {
				cancel();
				onSlowToReturn?.();
				offered.push(getActivities()[0].cancel);
			}
			return { message: 'Restarting Harper. This may take up to 60 seconds.' };
		});

		await clickRestart();

		expect(details.slice(-2)).toEqual([
			'Restarting instance 2 of 3. No other instance will be restarted.',
			"Waiting for instance 2 of 3. It accepted the restart but isn't back yet. No other instance will be restarted.",
		]);
		expect(offered).toEqual(['requested']);
		expect(restarted).toEqual(['ins-c', 'ins-b']);
	});

	it('never says it will carry on once Cancel was clicked', async () => {
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			restarted.push(targetOf(instanceClient));
			if (targetOf(instanceClient) === 'ins-b') {
				cancel();
				throw answeredWith(504);
			}
			return { message: 'Restarting Harper. This may take up to 60 seconds.' };
		});

		await clickRestart();

		expect(details.at(-1)).toBe(
			'Could not confirm instance 2 of 3. Waiting for it to answer. No other instance will be restarted.',
		);
		expect(sleep).not.toHaveBeenCalled();
		expect(restarted).toEqual(['ins-c', 'ins-b']);
	});

	it('cuts the pause after a failure short when Cancel is clicked during it', async () => {
		restartsEndingIn({ 'ins-c': refused() });
		let aborted: boolean | undefined;
		vi.mocked(sleep).mockImplementationOnce(async (_, signal) => {
			cancel();
			aborted = signal?.aborted;
		});

		await clickRestart();

		expect(aborted).toBe(true);
		expect(restarted).toEqual(['ins-c']);
	});

	it('ends as failed, not cancelled, when an instance failed before the Cancel', async () => {
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			restarted.push(targetOf(instanceClient));
			if (targetOf(instanceClient) === 'ins-c') { return { message: 'ok' }; }
			cancel();
			throw new Error('Not allowed');
		});

		await clickRestart();

		expect(restarted).toEqual(['ins-c', 'ins-b']);
		expect(outcome()).toEqual({
			state: 'failed',
			label: 'Cancelled after a failure',
			detail: '1 of 3 instances restarted. 1 instance failed to restart. 1 instance was left alone.',
		});
	});

	it('does not call a run cancelled when the Cancel had nothing left to stop', async () => {
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			restarted.push(targetOf(instanceClient));
			if (targetOf(instanceClient) !== 'ins-a') { return { message: 'ok' }; }
			cancel();
			throw new Error('Not allowed');
		});

		await clickRestart();

		expect(outcome()).toEqual({
			state: 'failed',
			label: 'Not fully restarted',
			detail: 'Only 2 "RUNNING" instances were restarted of 3 instances.',
		});
	});

	it('says no instance will be restarted when Cancel is clicked before the first one', async () => {
		vi.mocked(getClusterInfo).mockImplementation(async () => {
			cancel();
			return { id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster;
		});

		await clickRestart();

		expect(details).toEqual(['No instance will be restarted.']);
		expect(restarted).toEqual([]);
	});

	it('still says Cancelled when nothing was left uncertain', async () => {
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			restarted.push(targetOf(instanceClient));
			cancel();
			return { message: 'Restarting Harper. This may take up to 60 seconds.' };
		});

		await clickRestart();

		expect(restarted).toEqual(['ins-c']);
		expect(outcome()).toEqual({
			state: 'cancelled',
			label: undefined,
			detail: '1 of 3 instances restarted. 2 instances were left alone.',
		});
	});
});

describe('useRestartClusterClick, for the cluster mark while a member restarts', () => {
	function recordClusterReach() {
		const reach: (string | undefined)[] = [];
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			restarted.push(targetOf(instanceClient));
			reach.push(getRestartState('clu-1')?.reach);
			return { message: 'ok' };
		});
		return reach;
	}

	beforeEach(() => {
		vi.mocked(getClusterInfo).mockResolvedValue(
			{ id: 'clu-1', instances: [instance('ins-a'), instance('ins-b')] } as Cluster,
		);
	});

	it('keeps it rolling while another member answers', async () => {
		const reach = recordClusterReach();

		await clickRestart();

		expect(restarted).toEqual(['ins-b', 'ins-a']);
		expect(reach).toEqual(['rolling', 'rolling']);
		expect(getRestartState('clu-1')).toBeUndefined();
	});

	it('marks it down while it restarts the only member still answering', async () => {
		vi.mocked(getInstanceUserInfo).mockImplementation(async ({ instanceClient }) => {
			if (targetOf(instanceClient) === 'ins-b') {
				throw new Error('connect ECONNREFUSED');
			}
			return {} as never;
		});
		const reach = recordClusterReach();

		await clickRestart();

		expect(restarted).toEqual(['ins-a']);
		expect(reach).toEqual(['down']);
		expect(getRestartState('clu-1')).toBeUndefined();
	});
});
