import { apiClient } from '@/config/apiClient';
import { onlineManager } from '@tanstack/react-query';
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	fetchOrOfflineError,
	installOfflineErrors,
	OFFLINE_MESSAGE,
	OfflineError,
	reportUnlessOffline,
} from './offlineError';
import { isUnansweredWrite } from './unansweredWrite';

const REMOTE = 'https://ins-1.example.com:9925/';

function networkError(config: InternalAxiosRequestConfig) {
	return new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
}

/** A real axios client, so its own interceptor order and error objects are what's tested. */
function client(answer: (config: InternalAxiosRequestConfig) => Promise<AxiosResponse>, baseURL = REMOTE) {
	const instance = axios.create({ baseURL, adapter: answer });
	installOfflineErrors(instance);
	return instance;
}

const drop = (config: InternalAxiosRequestConfig) => Promise.reject(networkError(config));
const send = (instance: ReturnType<typeof client>) =>
	instance.post('/', { operation: 'insert' }).then(() => 'answered', (error: unknown) => error);

beforeEach(() => {
	vi.stubGlobal('window', { location: new URL('https://studio.example.com/') });
});

afterEach(() => {
	onlineManager.setOnline(true);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('installOfflineErrors', () => {
	it('explains a write that failed while the browser had no connection, and does not call its outcome unknown', async () => {
		onlineManager.setOnline(false);

		const error = await send(client(drop));

		expect(error).toBeInstanceOf(OfflineError);
		expect((error as OfflineError).message).toMatch(/^You're offline, so we can't reach the server/);
		expect((error as OfflineError).cause).toBeInstanceOf(AxiosError);
		expect(isUnansweredWrite(error)).toBe(false);
	});

	it('leaves a write that was on its way when the connection dropped as an unknown outcome', async () => {
		const error = await send(client((config) => {
			onlineManager.setOnline(false);
			return drop(config);
		}));

		expect(error).toBeInstanceOf(AxiosError);
		expect(isUnansweredWrite(error)).toBe(true);
	});

	it('does not say offline once the browser reports a connection again', async () => {
		onlineManager.setOnline(false);
		const error = await send(client((config) => {
			onlineManager.setOnline(true);
			return drop(config);
		}));

		expect(error).toBeInstanceOf(AxiosError);
	});

	it('still sends, and succeeds, when the browser is wrong about being offline', async () => {
		onlineManager.setOnline(false);
		const answer = vi.fn((config: InternalAxiosRequestConfig) =>
			Promise.resolve({ data: 'ok', status: 200, statusText: 'OK', headers: {}, config } as AxiosResponse)
		);

		await expect(send(client(answer))).resolves.toBe('answered');
		expect(answer).toHaveBeenCalledTimes(1);
	});

	it.each([AxiosError.ECONNABORTED, AxiosError.ETIMEDOUT])(
		'leaves a %s alone while offline: a request held open until it timed out went out',
		async (code) => {
			onlineManager.setOnline(false);

			const error = await send(client((config) => Promise.reject(new AxiosError('timeout', code, config))));

			expect(isUnansweredWrite(error)).toBe(true);
		},
	);

	it('leaves an answer alone, whatever the browser reports', async () => {
		onlineManager.setOnline(false);
		const refusal = (config: InternalAxiosRequestConfig) =>
			Promise.reject(
				new AxiosError('Bad', AxiosError.ERR_BAD_REQUEST, config, undefined, { status: 400 } as AxiosResponse),
			);

		expect(((await send(client(refusal))) as AxiosError).response?.status).toBe(400);
	});

	it.each([
		'http://localhost:9925',
		'http://localhost.:9925/',
		'http://harper.localhost:9925/',
		'http://127.0.0.1:9925/',
		'http://[::1]:9925/',
		'http://[::ffff:127.0.0.1]:9925/',
	])('leaves a failure from %s alone: an instance on this computer needs no connection', async (baseURL) => {
		onlineManager.setOnline(false);

		expect(await send(client(drop, baseURL))).toBeInstanceOf(AxiosError);
	});

	// The shipped local Studio build's instance client has `baseURL: '/'`, so the host is the page's own.
	it.each([['http://localhost:9925/', AxiosError], ['http://192.168.1.20:9925/', OfflineError]])(
		'resolves a relative baseURL against a page on %s',
		async (page, expected) => {
			vi.stubGlobal('window', { location: new URL(page) });
			onlineManager.setOnline(false);

			expect(await send(client(drop, '/'))).toBeInstanceOf(expected);
		},
	);

	it('is on the central manager client', async () => {
		onlineManager.setOnline(false);

		await expect(apiClient.post('/Logout/' as never, {}, { adapter: drop, baseURL: REMOTE })).rejects.toBeInstanceOf(
			OfflineError,
		);
	});

	it('judges each send by itself, not by the client or an earlier request', async () => {
		const instance = client(drop);

		expect(await send(instance)).toBeInstanceOf(AxiosError);
		onlineManager.setOnline(false);
		expect(await send(instance)).toBeInstanceOf(OfflineError);
	});

	// A request held for a restart is stamped when it goes, not when it was asked for.
	it('reads the connection after the interceptors registered later have run', async () => {
		const instance = client(drop);
		instance.interceptors.request.use(async (config) => {
			await Promise.resolve();
			onlineManager.setOnline(false);
			return config;
		});

		expect(await send(instance)).toBeInstanceOf(OfflineError);
	});
});

describe('fetchOrOfflineError', () => {
	const failFetch = (error: unknown) => vi.stubGlobal('fetch', vi.fn(() => Promise.reject(error)));

	it('explains a fetch that failed while the browser had no connection', async () => {
		onlineManager.setOnline(false);
		failFetch(new TypeError('Failed to fetch'));

		await expect(fetchOrOfflineError(REMOTE, { method: 'POST' })).rejects.toBeInstanceOf(OfflineError);
	});

	it('leaves one sent with a connection alone, even if it is gone now', async () => {
		const failure = new TypeError('Failed to fetch');
		vi.stubGlobal(
			'fetch',
			vi.fn(() => {
				onlineManager.setOnline(false);
				return Promise.reject(failure);
			}),
		);

		await expect(fetchOrOfflineError(REMOTE, { method: 'POST' })).rejects.toBe(failure);
	});

	it('leaves a cancelled one alone while offline', async () => {
		onlineManager.setOnline(false);
		const aborted = new DOMException('Aborted', 'AbortError');
		failFetch(aborted);

		await expect(fetchOrOfflineError(REMOTE, { method: 'POST' })).rejects.toBe(aborted);
	});
});

describe('reportUnlessOffline', () => {
	it('keeps an offline failure, and one that wraps it, out of RUM, which collects console.error', () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const consoleDebug = vi.spyOn(console, 'debug').mockImplementation(() => {});
		const request = { data: 'password=hunter2' } as InternalAxiosRequestConfig;
		const offline = new OfflineError(networkError(request));

		reportUnlessOffline(offline);
		reportUnlessOffline(new Error("Couldn't package it", { cause: offline }), 'while deploying');

		expect(consoleError).not.toHaveBeenCalled();
		expect(consoleDebug.mock.calls).toEqual([
			['Failed while offline', OFFLINE_MESSAGE],
			['Failed while offline', 'while deploying', OFFLINE_MESSAGE],
		]);
	});

	it('reports anything else, in the caller’s words', () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new Error('boom', { cause: new Error('why') });
		(failure.cause as Error).cause = failure;

		reportUnlessOffline(failure);
		reportUnlessOffline(failure, 'while deploying');

		expect(consoleError.mock.calls).toEqual([[failure], ['while deploying', failure]]);
	});
});
