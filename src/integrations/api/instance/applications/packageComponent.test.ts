import { afterEach, describe, expect, it, vi } from 'vitest';

const connection = vi.hoisted(() => ({ mode: 'direct' as 'direct' | 'proxy', token: 't' }));

vi.mock('@/integrations/api/sse/resolveInstanceConnection', () => ({
	resolveInstanceConnection: () => ({
		url: 'https://host:9925/',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'text/event-stream',
			Authorization: `Bearer ${connection.token}`,
		},
		credentials: 'same-origin' as RequestCredentials,
		mode: connection.mode,
	}),
}));

import { authStore } from '@/features/auth/store/authStore';
import { markContainerOpAccepted, markRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import {
	ArchiveNotStreamedError,
	downloadComponentArchive,
	fetchComponentArchive,
	FileFilledError,
	SignInChangedError,
	supportsStreamedPackage,
} from './packageComponent';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	resetRestartTracker();
	connection.mode = 'direct';
	connection.token = 't';
});

const archiveArgs = { connection: { id: 'clu-1' as const }, project: 'web', skipNodeModules: true };
const args = { ...archiveArgs, isSignInCurrent: () => true };

describe('fetchComponentArchive', () => {
	it('asks for the streamed archive and returns its bytes', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } }),
		);
		vi.stubGlobal('fetch', fetchMock);

		const archive = await fetchComponentArchive(archiveArgs);

		expect(await archive.text()).toBe('gzip-bytes');
		const init = fetchMock.mock.calls[0][1] as RequestInit & { headers: Record<string, string> };
		expect(JSON.parse(init.body as string)).toEqual({
			operation: 'package_component',
			project: 'web',
			skip_node_modules: true,
			stream: true,
		});
		expect(init.headers.Accept).toBe('application/gzip, application/json');
		expect(init.headers.Authorization).toBe('Bearer t');
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it('gives up on an archive that never finishes, and on a caller who stops waiting', async () => {
		const fetchMock = vi.fn((_url: string, init: RequestInit) =>
			new Promise((_resolve, reject) => {
				init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
			})
		);
		vi.stubGlobal('fetch', fetchMock);
		const caller = new AbortController();

		const pending = fetchComponentArchive({ ...archiveArgs, signal: caller.signal }).catch((caught: unknown) => caught);
		caller.abort(new Error('closed'));

		expect(await pending).toMatchObject({ message: 'closed' });
	});

	it("keeps its deadline and the caller's abort in a browser without AbortSignal.any or AbortSignal.timeout", async () => {
		const { any, timeout } = AbortSignal;
		Object.assign(AbortSignal, { any: undefined, timeout: undefined });
		vi.useFakeTimers();
		try {
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init: RequestInit) =>
					new Promise((_resolve, reject) => {
						init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
					})
				),
			);
			const timedOut = fetchComponentArchive({ ...archiveArgs, signal: new AbortController().signal }).catch((
				caught: unknown,
			) => caught);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(await timedOut).toMatchObject({ name: 'TimeoutError' });

			const caller = new AbortController();
			const closed = fetchComponentArchive({ ...archiveArgs, signal: caller.signal }).catch((caught: unknown) =>
				caught
			);
			caller.abort(new Error('closed'));
			expect(await closed).toMatchObject({ message: 'closed' });
		} finally {
			vi.useRealTimers();
			Object.assign(AbortSignal, { any, timeout });
		}
	});

	it('refuses Fabric Connect before any request', async () => {
		connection.mode = 'proxy';
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		await expect(fetchComponentArchive(archiveArgs)).rejects.toThrow('needs a direct connection');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects with Harper's own words when it refuses", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"Project not found"}', { status: 404 })));

		await expect(fetchComponentArchive(archiveArgs)).rejects.toMatchObject({
			name: 'HarperRefusalError',
			message: 'Project not found',
		});
	});

	it('rejects a JSON answer, which is the base64 shape it did not ask for', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response('{"payload":"…"}', { headers: { 'content-type': 'application/json' } })),
		);

		await expect(fetchComponentArchive(archiveArgs)).rejects.toThrow('rather than an archive');
	});
});

describe('supportsStreamedPackage', () => {
	it.each([
		['5.2.2', false],
		['5.2.3-beta.1', false],
		['5.2.3', true],
		['5.3.0-alpha.1', true],
		['5.4.2', true],
		['v5.4.2', false],
		[undefined, false],
	])('%s → %s', (version, expected) => {
		expect(supportsStreamedPackage(version)).toBe(expected);
	});
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Errors as a real fetch body does when its request aborts.
function streamedArchive(init: RequestInit) {
	let source!: ReadableStreamDefaultController<Uint8Array>;
	const cancel = vi.fn();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			source = controller;
		},
		cancel,
	});
	init.signal?.addEventListener('abort', () => source.error(init.signal?.reason));
	return {
		response: new Response(body, { headers: { 'content-type': 'application/gzip' } }),
		send: (text: string) => source.enqueue(encoder.encode(text)),
		end: () => source.close(),
		fail: (error: Error) => source.error(error),
		cancel,
	};
}

function pickedFile() {
	const written: string[] = [];
	const sink = {
		write: vi.fn((chunk: Uint8Array) => {
			written.push(decoder.decode(chunk));
		}),
		close: vi.fn(),
		abort: vi.fn(),
	};
	const createWritable = vi.fn(() => Promise.resolve(new WritableStream<Uint8Array>(sink)));
	const getFile = vi.fn(async () => new File([], 'web.tar.gz'));
	const file = { name: 'web.tar.gz', createWritable, getFile } as unknown as FileSystemFileHandle;
	return { file, createWritable, getFile, sink, written };
}

describe('downloadComponentArchive', () => {
	it('asks for the streamed archive and returns it whole without a file to write', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } }),
		);
		vi.stubGlobal('fetch', fetchMock);

		const archive = await downloadComponentArchive(args);

		expect(await archive?.text()).toBe('gzip-bytes');
		expect(archive?.type).toBe('application/gzip');
		const init = fetchMock.mock.calls[0][1] as RequestInit & { headers: Record<string, string> };
		expect(JSON.parse(init.body as string)).toEqual({
			operation: 'package_component',
			project: 'web',
			skip_node_modules: true,
			stream: true,
		});
		expect(init.headers.Accept).toBe('application/gzip, application/json');
		expect(init.headers.Authorization).toBe('Bearer t');
	});

	it.each([
		['Application/Gzip', 'archive'],
		['Application/JSON; charset=utf-8', 'json'],
	])('reads a %s content type case-insensitively', async (type, expected) => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { headers: { 'content-type': type } })));

		const outcome = await downloadComponentArchive(args).then(
			() => 'archive',
			(caught: unknown) => caught instanceof ArchiveNotStreamedError ? 'json' : caught,
		);

		expect(outcome).toBe(expected);
	});

	it('writes the archive into the picked file and commits it', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } })),
		);
		const { file, sink, written } = pickedFile();

		await expect(downloadComponentArchive({ ...args, file })).resolves.toBeUndefined();

		expect(written.join('')).toBe('gzip-bytes');
		expect(sink.close).toHaveBeenCalledOnce();
		expect(sink.abort).not.toHaveBeenCalled();
	});

	it("opens no writable when Harper refuses, and rejects with Harper's words", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"Project not found"}', { status: 404 })));
		const { file, createWritable } = pickedFile();

		await expect(downloadComponentArchive({ ...args, file })).rejects.toMatchObject({
			name: 'HarperRefusalError',
			message: 'Project not found',
		});
		expect(createWritable).not.toHaveBeenCalled();
	});

	// A cluster address can reach a node older than the one whose version was read.
	it('refuses to read a base64 JSON answer', async () => {
		const response = new Response('{"payload":"…"}', { headers: { 'content-type': 'application/json' } });
		const cancel = vi.spyOn(response.body!, 'cancel');
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
		const { file, createWritable } = pickedFile();

		await expect(downloadComponentArchive({ ...args, file })).rejects.toBeInstanceOf(ArchiveNotStreamedError);
		expect(cancel).toHaveBeenCalled();
		expect(createWritable).not.toHaveBeenCalled();
	});

	it('refuses a success that is not an archive', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } })),
		);
		const { file, createWritable } = pickedFile();

		await expect(downloadComponentArchive({ ...args, file })).rejects.toThrow('text/html rather than an archive');
		expect(createWritable).not.toHaveBeenCalled();
	});

	it('aborts the file rather than committing part of an archive', async () => {
		let archive!: ReturnType<typeof streamedArchive>;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init: RequestInit) => {
				archive = streamedArchive(init);
				return Promise.resolve(archive.response);
			}),
		);
		const { file, sink, written } = pickedFile();

		const pending = downloadComponentArchive({ ...args, file }).catch((caught: unknown) => caught);
		await vi.waitFor(() => expect(archive).toBeDefined());
		archive.send('first half');
		await vi.waitFor(() => expect(written.join('')).toBe('first half'));
		archive.fail(new TypeError('network error'));

		expect(await pending).toMatchObject({ message: 'network error' });
		expect(written.join('')).toBe('first half');
		expect(sink.abort).toHaveBeenCalledOnce();
		expect(sink.close).not.toHaveBeenCalled();
	});

	it('cancels the archive when the file cannot be opened', async () => {
		let archive!: ReturnType<typeof streamedArchive>;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init: RequestInit) => {
				archive = streamedArchive(init);
				return Promise.resolve(archive.response);
			}),
		);
		const { file, createWritable } = pickedFile();
		createWritable.mockRejectedValue(new DOMException('No space left', 'QuotaExceededError'));

		await expect(downloadComponentArchive({ ...args, file })).rejects.toMatchObject({ name: 'QuotaExceededError' });
		expect(archive.cancel).toHaveBeenCalled();
	});

	it('leaves a file alone that another download filled while this one was packaged', async () => {
		let archive!: ReturnType<typeof streamedArchive>;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init: RequestInit) => {
				archive = streamedArchive(init);
				return Promise.resolve(archive.response);
			}),
		);
		const { file, createWritable, getFile } = pickedFile();
		getFile.mockResolvedValue(new File(['newer'], 'web.tar.gz'));

		await expect(downloadComponentArchive({ ...args, file })).rejects.toBeInstanceOf(FileFilledError);
		expect(createWritable).not.toHaveBeenCalled();
		expect(archive.cancel).toHaveBeenCalled();
	});

	it('leaves a file alone that another download filled while this one arrived', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } })),
		);
		const { file, getFile, sink } = pickedFile();
		getFile.mockResolvedValueOnce(new File([], 'web.tar.gz')).mockResolvedValue(new File(['newer'], 'web.tar.gz'));

		await expect(downloadComponentArchive({ ...args, file })).rejects.toBeInstanceOf(FileFilledError);
		expect(sink.close).not.toHaveBeenCalled();
		expect(sink.abort).toHaveBeenCalled();
	});

	it('times out a silence, not a download that keeps arriving', async () => {
		vi.useFakeTimers();
		try {
			let archive!: ReturnType<typeof streamedArchive>;
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init: RequestInit) => {
					archive = streamedArchive(init);
					return Promise.resolve(archive.response);
				}),
			);

			const slow = downloadComponentArchive(args);
			for (let i = 0; i < 4; i++) {
				await vi.advanceTimersByTimeAsync(200_000);
				archive.send(`chunk ${i} `);
			}
			archive.end();
			expect(await (await slow)?.text()).toBe('chunk 0 chunk 1 chunk 2 chunk 3 ');

			const stalled = downloadComponentArchive(args).catch((caught: unknown) => caught);
			await vi.advanceTimersByTimeAsync(200_000);
			archive.send('one chunk');
			await vi.advanceTimersByTimeAsync(300_000);
			expect(await stalled).toMatchObject({ name: 'TimeoutError' });
		} finally {
			vi.useRealTimers();
		}
	});

	const DAYS_30 = 30 * 24 * 60 * 60 * 1000;

	function streamOnFakeTimers() {
		const state: { archive?: ReturnType<typeof streamedArchive> } = {};
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init: RequestInit) => {
				state.archive = streamedArchive(init);
				return Promise.resolve(state.archive.response);
			}),
		);
		return state;
	}

	it('times out a silence on schedule after the system clock moves back', async () => {
		vi.useFakeTimers();
		try {
			const state = streamOnFakeTimers();
			const download = downloadComponentArchive(args).catch((caught: unknown) => caught);
			await vi.waitFor(() => expect(state.archive).toBeDefined());
			await vi.advanceTimersByTimeAsync(1);

			vi.setSystemTime(Date.now() - DAYS_30);
			await vi.advanceTimersByTimeAsync(300_000);

			expect(await download).toMatchObject({ name: 'TimeoutError' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps a download that is still arriving when the system clock moves forward', async () => {
		vi.useFakeTimers();
		try {
			const state = streamOnFakeTimers();
			const download = downloadComponentArchive(args).catch((caught: unknown) => caught);
			await vi.waitFor(() => expect(state.archive).toBeDefined());
			await vi.advanceTimersByTimeAsync(200_000);
			state.archive!.send('still arriving');
			await vi.advanceTimersByTimeAsync(1);

			vi.setSystemTime(Date.now() + DAYS_30);
			await vi.advanceTimersByTimeAsync(200_000);
			state.archive!.end();

			expect(await (await download as Blob).text()).toBe('still arriving');
		} finally {
			vi.useRealTimers();
		}
	});

	it('refuses Fabric Connect before any request', async () => {
		connection.mode = 'proxy';
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		await expect(downloadComponentArchive(args)).rejects.toThrow('needs a direct connection');
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('downloadComponentArchive and a restarting instance', () => {
	function answerWithArchive() {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } })
		);
		vi.stubGlobal('fetch', fetchMock);
		return fetchMock;
	}

	it('waits until the instance is back, then sends once with the token held by then', async () => {
		const fetchMock = answerWithArchive();
		const release = markRestarting(['clu-1'], { reach: 'down', ttlMs: 60_000 });
		const download = downloadComponentArchive(args);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(fetchMock).not.toHaveBeenCalled();

		connection.token = 'renewed';
		release();

		expect(await (await download)?.text()).toBe('gzip-bytes');
		expect(fetchMock).toHaveBeenCalledOnce();
		expect((fetchMock.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer renewed');
	});

	it('sends nothing, and leaves the file alone, when the sign-in ends during the wait', async () => {
		const fetchMock = answerWithArchive();
		const { file, createWritable } = pickedFile();
		const release = markRestarting(['clu-1'], { reach: 'down', ttlMs: 60_000 });
		let current = true;
		const download = downloadComponentArchive({ ...args, file, isSignInCurrent: () => current });
		const rejected = expect(download).rejects.toBeInstanceOf(SignInChangedError);

		current = false;
		release();

		await rejected;
		expect(fetchMock).not.toHaveBeenCalled();
		expect(createWritable).not.toHaveBeenCalled();
	});

	it('refuses a download whose sign-in already ended without waiting for the restart', async () => {
		const fetchMock = answerWithArchive();
		markRestarting(['clu-1'], { reach: 'down', ttlMs: 60_000 });

		await expect(downloadComponentArchive({ ...args, isSignInCurrent: () => false }))
			.rejects.toBeInstanceOf(SignInChangedError);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('does not wait for a rolling restart, which only the proxy refuses', async () => {
		const fetchMock = answerWithArchive();
		markContainerOpAccepted({ clusterId: 'clu-1', instanceIds: [], label: 'Restarting', allAtOnce: false });

		await downloadComponentArchive(args);

		expect(fetchMock).toHaveBeenCalledOnce();
	});
});

describe('an expired operation token', () => {
	const archiveResponse = () => new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } });

	it('is recovered once, and the request sent again with the new token', async () => {
		vi.spyOn(authStore, 'getConnectionGeneration').mockReturnValue(3);
		const recover = vi.spyOn(authStore, 'recoverExpiredOperationToken').mockImplementation(async () => {
			connection.token = 'fresh';
			return 'fresh';
		});
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response('token expired', { status: 403 }))
			.mockResolvedValueOnce(archiveResponse());
		vi.stubGlobal('fetch', fetchMock);

		const archive = await downloadComponentArchive(args);

		expect(await archive?.text()).toBe('gzip-bytes');
		expect(recover).toHaveBeenCalledWith('clu-1');
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect((fetchMock.mock.calls[1][1] as { headers: Record<string, string> }).headers.Authorization).toBe(
			'Bearer fresh',
		);
	});

	it('is not recovered for a 403 that refuses the operation itself', async () => {
		const recover = vi.spyOn(authStore, 'recoverExpiredOperationToken');
		const fetchMock = vi.fn().mockResolvedValue(new Response('{"error":"Not permitted"}', { status: 403 }));
		vi.stubGlobal('fetch', fetchMock);

		await expect(downloadComponentArchive(args)).rejects.toMatchObject({
			name: 'HarperRefusalError',
			message: 'Not permitted',
		});
		expect(recover).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('is not replayed on a connection that changed while it was recovered', async () => {
		vi.spyOn(authStore, 'getConnectionGeneration').mockReturnValueOnce(3).mockReturnValueOnce(3).mockReturnValue(4);
		vi.spyOn(authStore, 'recoverExpiredOperationToken').mockResolvedValue('fresh');
		const fetchMock = vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValue(
			archiveResponse(),
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(fetchComponentArchive(archiveArgs)).rejects.toThrow("Harper couldn't package web (status 401).");
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('is not recovered once the request has timed out', async () => {
		vi.useFakeTimers();
		try {
			const recover = vi.spyOn(authStore, 'recoverExpiredOperationToken');
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init: RequestInit) => {
					const stalled = new ReadableStream<Uint8Array>({
						start(controller) {
							init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
						},
					});
					return Promise.resolve(new Response(stalled, { status: 401 }));
				}),
			);

			const outcome = downloadComponentArchive(args).catch((caught: unknown) => caught);
			await vi.advanceTimersByTimeAsync(300_000);

			expect(await outcome).toMatchObject({ name: 'TimeoutError' });
			expect(recover).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('is not replayed once the request times out during recovery', async () => {
		vi.useFakeTimers();
		try {
			vi.spyOn(authStore, 'recoverExpiredOperationToken').mockImplementation(() =>
				new Promise((resolve) => setTimeout(() => resolve('fresh'), 400_000))
			);
			const fetchMock = vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValue(
				archiveResponse(),
			);
			vi.stubGlobal('fetch', fetchMock);

			const outcome = downloadComponentArchive(args).catch((caught: unknown) => caught);
			let ended = false;
			void outcome.then(() => {
				ended = true;
			});
			await vi.advanceTimersByTimeAsync(300_000);

			expect(ended).toBe(true);
			expect(await outcome).toMatchObject({ name: 'TimeoutError' });
			await vi.advanceTimersByTimeAsync(100_000);
			expect(fetchMock).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not count a restart's wait as Harper's silence", async () => {
		vi.useFakeTimers();
		try {
			let release = () => {};
			vi.spyOn(authStore, 'recoverExpiredOperationToken').mockImplementation(async () => {
				release = markRestarting(['clu-1'], { reach: 'down', ttlMs: 900_000 });
				return 'fresh';
			});
			const fetchMock = vi.fn((_url: string, init: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
				})
			)
				.mockResolvedValueOnce(new Response('', { status: 401 }));
			vi.stubGlobal('fetch', fetchMock);

			const outcome = downloadComponentArchive(args).catch((caught: unknown) => caught);
			await vi.advanceTimersByTimeAsync(400_000);
			release();
			await vi.advanceTimersByTimeAsync(299_000);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(fetchMock.mock.calls[1][1].signal?.aborted).toBe(false);

			await vi.advanceTimersByTimeAsync(1_000);
			expect(await outcome).toMatchObject({ name: 'TimeoutError' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('reports a timeout, not a refusal, when a refusal body stalls', async () => {
		connection.token = '';
		vi.useFakeTimers();
		try {
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init: RequestInit) => {
					const stalled = new ReadableStream<Uint8Array>({
						start(controller) {
							init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
						},
					});
					return Promise.resolve(new Response(stalled, { status: 500 }));
				}),
			);

			const outcome = fetchComponentArchive(archiveArgs).catch((caught: unknown) => caught);
			await vi.advanceTimersByTimeAsync(300_000);

			expect(await outcome).toMatchObject({ name: 'TimeoutError' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('rejects as before when no new token can be had', async () => {
		vi.spyOn(authStore, 'recoverExpiredOperationToken').mockResolvedValue(null);
		const fetchMock = vi.fn().mockResolvedValue(new Response('token expired', { status: 403 }));
		vi.stubGlobal('fetch', fetchMock);

		await expect(downloadComponentArchive(args)).rejects.toMatchObject({ message: 'token expired' });
		expect(fetchMock).toHaveBeenCalledOnce();
	});
});
