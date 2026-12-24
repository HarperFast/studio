/** @vitest-environment jsdom */
import { useRestartInstanceClick } from '@/hooks/useRestartInstanceClick';
import { waitUntilAnsweringAfterRestart } from '@/integrations/api/instance/status/restartInstance';
import {
	RESTART_UNCONFIRMED_MESSAGE,
	RESTART_UNCONFIRMED_TITLE,
} from '@/integrations/api/instance/status/restartUnconfirmed';
import { OUTCOME_UNKNOWN_TITLE } from '@/integrations/api/unansweredWrite';
import { forgetActivities, getActivities, subscribeToActivityEvents } from '@/lib/activity/activityStore';
import { isRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import * as restartTracker from '@/lib/restart/restartTracker';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { PropsWithChildren } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ clusterId: 'clu-1', instanceId: 'ins-1' }),
}));

vi.mock(import('@/integrations/api/instance/status/restartInstance'), async (importOriginal) => ({
	...await importOriginal(),
	waitUntilAnsweringAfterRestart: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

vi.mock('@/lib/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(true),
}));

function restartAnswering(failure: (config: InternalAxiosRequestConfig) => AxiosError) {
	const post = vi.fn((_url: string, data: unknown) => Promise.reject(failure({ method: 'post', data } as never)));
	return { post } as unknown as AxiosInstance;
}

function probeTimeout(config: InternalAxiosRequestConfig) {
	return new AxiosError('timeout of 3000ms exceeded', AxiosError.ECONNABORTED, config);
}

/**
 * Harper accepts the restart (bin/restart.ts answers before it tears down), then each `user_info`
 * probe gets what `userInfo` returns for its 1-based attempt number.
 */
function restartAccepted(userInfo: (attempt: number, config: InternalAxiosRequestConfig) => Promise<unknown>) {
	let attempts = 0;
	const post = vi.fn((_url: string, data: { operation: string }) => {
		if (data.operation === 'restart') {
			return Promise.resolve({ data: { message: 'Restarting Harper. This may take up to 60 seconds.' } });
		}
		attempts += 1;
		return userInfo(attempts, { method: 'post', data } as InternalAxiosRequestConfig).then((answer) => ({
			data: answer,
		}));
	});
	const count = (operation: string) => post.mock.calls.filter(([, data]) => data.operation === operation).length;
	return { post, restarts: () => count('restart'), probes: () => count('user_info') };
}

const neverAnswers = (_attempt: number, config: InternalAxiosRequestConfig) => Promise.reject(probeTimeout(config));

function render(instanceClient: AxiosInstance) {
	const queryClient = new QueryClient({ mutationCache: new MutationCache({ onError: mutationErrorHandler }) });
	queryClient.setQueryData(['clu-1'], { name: 'Production', instances: [{ id: 'ins-1', name: 'Production east' }] });
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(() => useRestartInstanceClick({ operation: 'restart', instanceClient }), { wrapper }).result;
}

/** The one place it is reported: the global handler's toast would repeat it. */
function onlyActivity() {
	expect(toast.error).not.toHaveBeenCalled();
	expect(getActivities()).toHaveLength(1);
	const [{ title, state, label, detail, serverMessage }] = getActivities();
	expect(title).toBe('Restarting Production east');
	return { state, label, detail, serverMessage };
}

describe('useRestartInstanceClick', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetRestartTracker();
		vi.mocked(waitUntilAnsweringAfterRestart).mockResolvedValue(undefined);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});
	afterEach(() => {
		forgetActivities();
		vi.restoreAllMocks();
	});

	it('does not call a restart that got no answer a failure', async () => {
		const result = render(
			restartAnswering((config) => new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, config)),
		);

		await act(() => result.current.onRestartClick());

		expect(onlyActivity()).toEqual({
			state: 'unknown',
			label: OUTCOME_UNKNOWN_TITLE,
			detail: expect.stringContaining("couldn't confirm whether"),
			serverMessage: undefined,
		});
		expect(console.error).toHaveBeenCalledTimes(1);
	});

	it('sends no restart, and says it failed, when the target cannot be marked', async () => {
		vi.spyOn(restartTracker, 'markRestarting').mockImplementationOnce(() => {
			throw new Error('tracker broke');
		});
		const instance = restartAccepted(async () => ({}));
		const result = render(instance as unknown as AxiosInstance);

		await act(() => result.current.onRestartClick());

		expect(instance.restarts()).toBe(0);
		expect(onlyActivity()).toMatchObject({ state: 'failed', serverMessage: 'tracker broke' });
	});

	it('keeps a restart that got no answer marked until its target answers again', async () => {
		let answered = () => {};
		vi.mocked(waitUntilAnsweringAfterRestart).mockReturnValueOnce(new Promise<void>((resolve) => (answered = resolve)));
		const result = render(
			restartAnswering((config) =>
				new AxiosError('Request failed with status code 504', AxiosError.ERR_BAD_RESPONSE, config, undefined, {
					status: 504,
					statusText: '',
					data: 'Proxied operation timed out after 30s on instance ins-1',
					headers: {},
					config,
				})
			),
		);

		await act(() => result.current.onRestartClick());

		expect(isRestarting('ins-1')).toBe(true);
		await act(async () => answered());
		expect(isRestarting('ins-1')).toBe(false);
	});

	it('still says a refused restart failed', async () => {
		const result = render(
			restartAnswering((config) =>
				new AxiosError('Request failed with status code 403', AxiosError.ERR_BAD_REQUEST, config, undefined, {
					status: 403,
					statusText: '',
					data: { error: 'This operation is restricted to super users' },
					headers: {},
					config,
				})
			),
		);

		await act(() => result.current.onRestartClick());

		expect(onlyActivity()).toEqual({
			state: 'failed',
			label: undefined,
			detail: undefined,
			serverMessage: 'This operation is restricted to super users',
		});
		expect(isRestarting('ins-1')).toBe(false);
		expect(waitUntilAnsweringAfterRestart).not.toHaveBeenCalled();
	});

	describe('a restart Harper accepted', () => {
		it('says it is not back yet, never that it failed, when the target does not answer again', async () => {
			const client = restartAccepted(neverAnswers);
			const result = render(client as unknown as AxiosInstance);

			await act(() => result.current.onRestartClick());

			expect(onlyActivity()).toEqual({
				state: 'unknown',
				label: RESTART_UNCONFIRMED_TITLE,
				detail: RESTART_UNCONFIRMED_MESSAGE,
				serverMessage: undefined,
			});
			expect(client.restarts()).toBe(1);
			expect(client.probes()).toBe(24);
			expect(isRestarting('ins-1')).toBe(false);
		});

		it('keeps the target marked and the button pending while it is slow to come back', async () => {
			let answer: (() => void) | undefined;
			const client = restartAccepted((attempt, config) =>
				attempt <= 12
					? neverAnswers(attempt, config)
					: new Promise((resolve) => {
						answer = () => resolve({ username: 'admin' });
					})
			);
			const result = render(client as unknown as AxiosInstance);

			let click: Promise<void> | undefined;
			act(() => {
				click = result.current.onRestartClick() as unknown as Promise<void>;
			});
			await vi.waitFor(() => expect(answer).toBeDefined());

			expect(isRestarting('ins-1')).toBe(true);
			const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
			expect(isRestarting('ins-1')).toBe(true);
			clock.mockRestore();
			expect(result.current.isRestartPending).toBe(true);
			expect(onlyActivity()).toMatchObject({
				state: 'running',
				detail: "Harper accepted the restart, but the instance isn't back yet. Still waiting for it.",
			});

			await act(async () => {
				answer!();
				await click;
			});

			expect(isRestarting('ins-1')).toBe(false);
			expect(onlyActivity()).toMatchObject({ state: 'succeeded', detail: 'The instance restarted.' });
			expect(client.restarts()).toBe(1);
		});

		it('says it restarted, with no slow-return notice, when the target answers right away', async () => {
			const client = restartAccepted(() => Promise.resolve({ username: 'admin' }));
			const events: string[] = [];
			const stopListening = subscribeToActivityEvents(({ type }) => events.push(type));
			const result = render(client as unknown as AxiosInstance);

			await act(() => result.current.onRestartClick());

			stopListening();
			expect(onlyActivity()).toMatchObject({ state: 'succeeded', detail: 'The instance restarted.' });
			expect(events).toEqual(['started', 'ended']);
			expect(isRestarting('ins-1')).toBe(false);
		});
	});
});
