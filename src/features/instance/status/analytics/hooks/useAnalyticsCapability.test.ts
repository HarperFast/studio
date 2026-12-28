// @vitest-environment jsdom
import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { queryErrorHandler } from '@/react-query/queryClient';
import { onlineManager, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { createElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnalyticsCapability } from './useAnalyticsCapability';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const SUPER_USER = { super_user: true } as LocalRolePermission;
const PLAIN_ROLE = { super_user: false } as LocalRolePermission;

let permission: LocalRolePermission | undefined;
vi.mock('@/hooks/useAuth', () => ({
	useInstanceAuth: () => ({ user: permission ? { role: { permission } } : null }),
}));

interface Request {
	operation: string;
	metric?: string;
}
type Answer = (request: Request) => unknown;

const ROWS = [{ id: 1, metric: 'resource-usage' }];

function harper(answers: Record<string, Answer> = {}) {
	const answer: Record<string, Answer> = {
		registration_info: () => ({ version: '5.4.6' }),
		get_configuration: () => ({ analytics: { aggregatePeriod: 60, replicate: false } }),
		get_analytics: () => ROWS,
		...answers,
	};
	const post = vi.fn(async (_path: string, request: Request) => ({ data: await answer[request.operation](request) }));
	const asked = (operation: string) => post.mock.calls.filter(([, request]) => request.operation === operation).length;
	return { post, asked };
}

function refusal(status: number, message = 'refused') {
	const response = { status, data: { error: message } } as AxiosResponse;
	return new AxiosError(message, AxiosError.ERR_BAD_REQUEST, undefined, undefined, response);
}

function throws(error: Error): Answer {
	return () => {
		throw error;
	};
}

function mountInstance(post: ReturnType<typeof harper>['post']) {
	const client = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		defaultOptions: { queries: { gcTime: 0 } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
	const params = (entityId: string): InstanceClientIdConfig & InstanceTypeConfig => ({
		instanceClient: { post } as never,
		entityId: entityId as never,
		entityType: 'instance',
	});
	return renderHook((entityId) => useAnalyticsCapability(params(entityId)), { wrapper, initialProps: 'inst-X' });
}

function mount(post: ReturnType<typeof harper>['post']) {
	return mountInstance(post).result;
}

async function settle(post: ReturnType<typeof harper>['post']) {
	const result = mount(post);
	await waitFor(() => {
		expect(result.current.isLoading).toBe(false);
		expect(result.current.isFetching).toBe(false);
	});
	return result.current;
}

async function settleWithRetries(post: ReturnType<typeof harper>['post']) {
	const result = mount(post);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(20_000);
	});
	return result;
}

beforeEach(() => {
	permission = SUPER_USER;
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
	onlineManager.setOnline(true);
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.mocked(toast.error).mockClear();
});

describe('useAnalyticsCapability', () => {
	describe('the probe', () => {
		it('is supported, with no problem, when the first metric resolves', async () => {
			const { post, asked } = harper();
			const capability = await settle(post);
			expect(capability.supported).toBe(true);
			expect(capability.problem).toBeUndefined();
			expect(asked('get_analytics')).toBe(1);
		});

		it('falls through to the next metric on a 4xx (metric-not-found) error', async () => {
			const { post, asked } = harper({
				get_analytics: ({ metric }) => {
					if (metric === 'resource-usage') { throw refusal(404); }
					return ROWS;
				},
			});
			expect((await settle(post)).supported).toBe(true);
			expect(asked('get_analytics')).toBe(2);
		});

		it('asks once per attempt on a 5xx, rather than walking the metrics, and reports the failure', async () => {
			vi.useFakeTimers();
			const { post, asked } = harper({ get_analytics: throws(refusal(503)) });
			const result = await settleWithRetries(post);
			expect(result.current.supported).toBe(false);
			expect(result.current.problem).toMatchObject({ kind: 'check-failed' });
			expect(asked('get_analytics')).toBe(3);
		});

		it('leaves the failure to the notice instead of toasting it too', async () => {
			vi.useFakeTimers();
			const { post } = harper({ get_analytics: throws(refusal(503)) });
			await settleWithRetries(post);
			expect(toast.error).not.toHaveBeenCalled();
			expect(console.error).toHaveBeenCalled();
		});

		it.each([[401, 'sign-in-refused'], [403, 'role-refused']])(
			'reads a %i as %s, at once and without trying other metrics',
			async (status, kind) => {
				const { post, asked } = harper({ get_analytics: throws(refusal(status)) });
				const capability = await settle(post);
				expect(capability.problem).toEqual({ kind });
				expect(capability.supported).toBe(false);
				expect(asked('get_analytics')).toBe(1);
				expect(toast.error).not.toHaveBeenCalled();
			},
		);

		it('checks again on retry()', async () => {
			vi.useFakeTimers();
			let failing = true;
			const { post } = harper({
				get_analytics: () => {
					if (failing) { throw refusal(503); }
					return ROWS;
				},
			});
			const result = await settleWithRetries(post);
			expect(result.current.supported).toBe(false);
			failing = false;
			await act(async () => {
				result.current.retry();
				await vi.advanceTimersByTimeAsync(1_000);
			});
			expect(result.current.supported).toBe(true);
			expect(result.current.problem).toBeUndefined();
		});

		it('keeps giving the reason while retry() is checking', async () => {
			vi.useFakeTimers();
			let hang = false;
			const { post } = harper({
				get_analytics: () => {
					if (hang) { return new Promise(() => {}); }
					throw refusal(503);
				},
			});
			const result = await settleWithRetries(post);
			hang = true;
			await act(async () => {
				result.current.retry();
				await vi.advanceTimersByTimeAsync(100);
			});
			expect(result.current.isFetching).toBe(true);
			expect(result.current.isLoading).toBe(false);
			expect(result.current.problem).toMatchObject({ kind: 'check-failed' });
		});

		it('does not carry a failure over to another instance', async () => {
			let hang = false;
			const { post } = harper({
				get_analytics: () => {
					if (hang) { return new Promise(() => {}); }
					throw refusal(401);
				},
			});
			const { result, rerender } = mountInstance(post);
			await waitFor(() => expect(result.current.problem).toEqual({ kind: 'sign-in-refused' }));
			hang = true;
			rerender('inst-Y');
			expect(result.current.problem).toBeUndefined();
			expect(result.current.isLoading).toBe(true);
		});

		it('forgets a failure once a check succeeds, so it cannot come back when the cached answer has gone', async () => {
			vi.useFakeTimers();
			let answer: Answer = throws(refusal(401));
			const { post } = harper({ get_analytics: (request) => answer(request) });
			const { result, rerender } = mountInstance(post);
			const wait = (ms: number) => act(async () => void await vi.advanceTimersByTimeAsync(ms));
			await wait(1_000);
			expect(result.current.problem).toEqual({ kind: 'sign-in-refused' });
			answer = () => ROWS;
			act(() => result.current.retry());
			await wait(1_000);
			expect(result.current.supported).toBe(true);
			rerender('inst-Y');
			await wait(31 * 60_000);
			answer = () => new Promise(() => {});
			rerender('inst-X');
			await wait(1_000);
			expect(result.current.isLoading).toBe(true);
			expect(result.current.problem).toBeUndefined();
		});

		it('is still loading, rather than settled with nothing to say, while the browser is offline', async () => {
			let answerVersion: (answer: unknown) => void = () => {};
			const { post, asked } = harper({
				registration_info: () => new Promise((resolve) => (answerVersion = resolve)),
			});
			const result = mount(post);
			await waitFor(() => expect(asked('registration_info')).toBe(1));
			await act(async () => {
				onlineManager.setOnline(false);
				answerVersion({ version: '5.4.6' });
			});
			await waitFor(() => expect(result.current.isFetching).toBe(false));
			expect(asked('get_analytics')).toBe(0);
			expect(result.current.isLoading).toBe(true);
		});
	});

	describe('a Harper too old for get_analytics', () => {
		it('says so from the version, without asking it', async () => {
			const { post, asked } = harper({ registration_info: () => ({ version: '4.5.43' }) });
			const capability = await settle(post);
			expect(capability.problem).toEqual({ kind: 'too-old', version: '4.5.43' });
			expect(capability.supported).toBe(false);
			expect(asked('get_analytics')).toBe(0);
			expect(asked('get_configuration')).toBe(0);
		});

		it.each([
			['the first release with it', () => ({ version: '4.6.0' })],
			['a version that does not parse', () => ({ version: 'nightly' })],
			['no version', () => ({})],
			['a role that may not read the version', throws(refusal(403))],
		])('asks %s', async (_name, registration_info) => {
			const { post, asked } = harper({ registration_info });
			const capability = await settle(post);
			expect(capability.supported).toBe(true);
			expect(capability.problem).toBeUndefined();
			expect(asked('get_analytics')).toBe(1);
		});

		it('is recognised on retry() after the first version read failed', async () => {
			vi.useFakeTimers();
			let down = true;
			const { post } = harper({
				registration_info: () => {
					if (down) { throw refusal(503); }
					return { version: '4.5.43' };
				},
				get_analytics: () => {
					throw refusal(down ? 503 : 400);
				},
			});
			const result = await settleWithRetries(post);
			expect(result.current.problem).toMatchObject({ kind: 'check-failed' });
			down = false;
			await act(async () => {
				result.current.retry();
				await vi.advanceTimersByTimeAsync(20_000);
			});
			expect(result.current.problem).toEqual({ kind: 'too-old', version: '4.5.43' });
		});

		it('asks after one failed version read instead of waiting out its retries', async () => {
			vi.useFakeTimers();
			const { post, asked } = harper({ registration_info: throws(refusal(503)) });
			mount(post);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(500);
			});
			expect(asked('registration_info')).toBe(1);
			expect(asked('get_analytics')).toBe(1);
		});
	});

	describe('analytics turned off', () => {
		const off = { get_configuration: () => ({ analytics: { aggregatePeriod: -1 } }) };

		it('says so from the configuration while still offering what was recorded before', async () => {
			const { post } = harper({ ...off, get_analytics: () => [] });
			const capability = await settle(post);
			expect(capability.problem).toEqual({ kind: 'off', aggregatePeriod: -1 });
			expect(capability.supported).toBe(true);
		});

		it('is the reason given when the check fails as well, with the charts still left to try', async () => {
			vi.useFakeTimers();
			const { post } = harper({ ...off, get_analytics: throws(refusal(503)) });
			const result = await settleWithRetries(post);
			expect(result.current.problem).toEqual({ kind: 'off', aggregatePeriod: -1 });
			expect(result.current.supported).toBe(true);
		});

		it("does not hide that this role can't read analytics at all", async () => {
			const { post } = harper({ ...off, get_analytics: throws(refusal(403)) });
			const capability = await settle(post);
			expect(capability.problem).toEqual({ kind: 'role-refused' });
			expect(capability.supported).toBe(false);
		});

		it('clears once the configuration is read again with it on', async () => {
			let aggregatePeriod = -1;
			const { post } = harper({ get_configuration: () => ({ analytics: { aggregatePeriod } }) });
			const result = mount(post);
			await waitFor(() => expect(result.current.problem?.kind).toBe('off'));
			aggregatePeriod = 60;
			act(() => result.current.retry());
			await waitFor(() => expect(result.current.problem).toBeUndefined());
		});

		it('is not repeated from an old answer once neither read gets through', async () => {
			vi.useFakeTimers();
			let down = false;
			const unlessDown = (answer: unknown) => () => {
				if (down) { throw refusal(503); }
				return answer;
			};
			const { post } = harper({
				get_configuration: unlessDown({ analytics: { aggregatePeriod: -1 } }),
				get_analytics: unlessDown([]),
			});
			const result = await settleWithRetries(post);
			expect(result.current.problem?.kind).toBe('off');
			down = true;
			await act(async () => {
				result.current.retry();
				await vi.advanceTimersByTimeAsync(20_000);
			});
			expect(result.current.problem).toMatchObject({ kind: 'check-failed' });
		});
	});

	describe('an instance that has recorded nothing', () => {
		const quiet = { get_analytics: () => [] };

		it('is not told analytics is off when its configuration says it is on', async () => {
			const { post } = harper(quiet);
			const capability = await settle(post);
			expect(capability.supported).toBe(true);
			expect(capability.problem).toBeUndefined();
		});

		it.each([-1, 60])(
			'is not polled when its configuration already gives aggregatePeriod %i',
			async (aggregatePeriod) => {
				vi.useFakeTimers();
				const { post, asked } = harper({ ...quiet, get_configuration: () => ({ analytics: { aggregatePeriod } }) });
				mount(post);
				await act(async () => {
					await vi.advanceTimersByTimeAsync(180_000);
				});
				expect(asked('get_analytics')).toBe(1);
			},
		);

		it("says it may be off when this role can't read the configuration, without asking for it", async () => {
			permission = PLAIN_ROLE;
			const { post, asked } = harper(quiet);
			const capability = await settle(post);
			expect(capability.supported).toBe(true);
			expect(capability.problem).toEqual({ kind: 'maybe-off' });
			expect(asked('get_configuration')).toBe(0);
		});

		it('says it may be off when the configuration read fails, without a toast', async () => {
			const { post, asked } = harper({ ...quiet, get_configuration: throws(refusal(500)) });
			expect((await settle(post)).problem).toEqual({ kind: 'maybe-off' });
			expect(asked('get_configuration')).toBe(1);
			expect(toast.error).not.toHaveBeenCalled();
		});

		it('says nothing while the signed-in user is still loading', async () => {
			permission = undefined;
			const { post } = harper(quiet);
			expect((await settle(post)).problem).toBeUndefined();
		});

		it('looks again each minute and clears once rows arrive', async () => {
			vi.useFakeTimers();
			permission = PLAIN_ROLE;
			let rows: unknown[] = [];
			const { post, asked } = harper({ get_analytics: () => rows });
			const result = mount(post);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(1_000);
			});
			expect(result.current.problem).toEqual({ kind: 'maybe-off' });
			rows = ROWS;
			await act(async () => {
				await vi.advanceTimersByTimeAsync(60_000);
			});
			expect(result.current.problem).toBeUndefined();
			expect(asked('get_analytics')).toBe(2);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(300_000);
			});
			expect(asked('get_analytics')).toBe(2);
		});

		it('keeps the charts through a failed look, and goes on looking', async () => {
			vi.useFakeTimers();
			permission = PLAIN_ROLE;
			let answer: Answer = () => [];
			const { post } = harper({ get_analytics: (request) => answer(request) });
			const result = mount(post);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(1_000);
			});
			answer = throws(refusal(503));
			await act(async () => {
				await vi.advanceTimersByTimeAsync(70_000);
			});
			expect(result.current.problem).toMatchObject({ kind: 'check-failed' });
			expect(result.current.supported).toBe(true);
			answer = () => ROWS;
			await act(async () => {
				await vi.advanceTimersByTimeAsync(70_000);
			});
			expect(result.current.problem).toBeUndefined();
		});

		it('hides them, and stops looking, once this role is refused', async () => {
			vi.useFakeTimers();
			permission = PLAIN_ROLE;
			let answer: Answer = () => [];
			const { post, asked } = harper({ get_analytics: (request) => answer(request) });
			const result = mount(post);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(1_000);
			});
			expect(result.current.supported).toBe(true);
			answer = throws(refusal(403));
			await act(async () => {
				await vi.advanceTimersByTimeAsync(300_000);
			});
			expect(asked('get_analytics')).toBe(2);
			expect(result.current.problem).toEqual({ kind: 'role-refused' });
			expect(result.current.supported).toBe(false);
		});
	});

	it('says nothing to a role that cannot read the configuration while rows are arriving', async () => {
		permission = PLAIN_ROLE;
		const { post } = harper();
		expect((await settle(post)).problem).toBeUndefined();
	});
});
