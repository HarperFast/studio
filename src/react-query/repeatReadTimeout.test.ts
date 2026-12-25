/** @vitest-environment jsdom */
import { getListRolesQueryOptions } from '@/integrations/api/instance/auth/getListRoles';
import { getListUsersQueryOptions } from '@/integrations/api/instance/auth/getListUsers';
import { getSSHKeyQueryOptions } from '@/integrations/api/instance/ssh/getSSHKey';
import { getInstanceHealthQueryOptions } from '@/integrations/api/instance/status/getInstanceHealth';
import { getStatusQueryOptions } from '@/integrations/api/instance/status/getStatus';
import { QueryClient, QueryObserver, type QueryObserverOptions } from '@tanstack/react-query';
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FIRST_LOAD_MS = 60_000;
const REPEAT_MS = 15_000;

let answersAfterMs: number;
let timeouts: (number | undefined)[];

const instanceClient = axios.create({
	baseURL: 'https://instance.example.com:9925/',
	timeout: FIRST_LOAD_MS,
	// Axios leaves `timeout` to the adapter, so this one has to enforce it.
	adapter: (config: InternalAxiosRequestConfig) => {
		timeouts.push(config.timeout);
		return new Promise<AxiosResponse>((resolve, reject) => {
			if (config.timeout && config.timeout < answersAfterMs) {
				const message = `timeout of ${config.timeout}ms exceeded`;
				setTimeout(() => reject(new AxiosError(message, AxiosError.ECONNABORTED, config)), config.timeout);
			} else {
				setTimeout(
					() => resolve({ status: 200, statusText: 'OK', data: { answer: 1 }, headers: {}, config }),
					answersAfterMs,
				);
			}
		});
	},
});
const instance = { entityId: 'ins-test' as never, instanceClient };

// The timer that repeats each read only runs in a browser-like environment (`pollUnlessForbidden.integration.test.ts`).
describe('reads that repeat on a timer', () => {
	let queryClient: QueryClient;
	let stop: () => void;

	beforeEach(() => {
		vi.useFakeTimers();
		queryClient = new QueryClient();
		timeouts = [];
		answersAfterMs = 0;
	});

	afterEach(() => {
		stop();
		queryClient.clear();
		vi.useRealTimers();
	});

	function observe(options: unknown) {
		const observer = new QueryObserver(queryClient, options as QueryObserverOptions);
		stop = observer.subscribe(() => {});
		return observer;
	}

	describe.each([
		['get_status', getStatusQueryOptions(instance, true)],
		['list_users', getListUsersQueryOptions(instance)],
		['list_roles', getListRolesQueryOptions(instance)],
		['get_ssh_key', getSSHKeyQueryOptions({ ...instance, name: 'deploy' })],
	])('%s', (_operation, options) => {
		it('waits the full minute for the first load, so a slow instance still loads', async () => {
			answersAfterMs = 40_000;
			const observer = observe(options);

			await vi.advanceTimersByTimeAsync(40_000);

			expect(timeouts).toEqual([FIRST_LOAD_MS]);
			expect(observer.getCurrentResult().data).toEqual({ answer: 1 });
		});

		it('still waits the full minute on the retries of a first load that failed', async () => {
			answersAfterMs = Infinity;
			observe(options);

			await vi.advanceTimersByTimeAsync(3 * FIRST_LOAD_MS);

			expect(timeouts.length).toBeGreaterThan(1);
			expect(new Set(timeouts)).toEqual(new Set([FIRST_LOAD_MS]));
		});

		it('gives up on a repeat after 15 seconds, and keeps the answer it has', async () => {
			const observer = observe(options);
			await vi.advanceTimersByTimeAsync(0);
			answersAfterMs = Infinity;

			await vi.advanceTimersByTimeAsync(120_000);

			const [first, ...repeats] = timeouts;
			expect(first).toBe(FIRST_LOAD_MS);
			// One repeat and its three retries, then the timer asks again.
			expect(repeats.length).toBeGreaterThan(4);
			expect(new Set(repeats)).toEqual(new Set([REPEAT_MS]));
			expect(observer.getCurrentResult()).toMatchObject({ status: 'error', data: { answer: 1 } });

			answersAfterMs = 0;
			await vi.advanceTimersByTimeAsync(30_000);
			expect(observer.getCurrentResult().status).toBe('success');
		});
	});

	it('gives every health check 15 seconds, the first included, since nothing waits for it', async () => {
		answersAfterMs = Infinity;
		const observer = observe(getInstanceHealthQueryOptions(instance));

		await vi.advanceTimersByTimeAsync(REPEAT_MS);
		expect(observer.getCurrentResult().data).toBe(false);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(timeouts.length).toBeGreaterThan(1);
		expect(new Set(timeouts)).toEqual(new Set([REPEAT_MS]));
	});
});
