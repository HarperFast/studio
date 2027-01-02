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
import { downloadComponentArchive, fetchComponentArchive, supportsStreamedPackage } from './packageComponent';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	resetRestartTracker();
	connection.mode = 'direct';
	connection.token = 't';
});

const args = { connection: { id: 'clu-1' as const }, project: 'web', skipNodeModules: true };

const GZIP_MAGIC = String.fromCharCode(0x1f, 0x8b);
const gzipped = (text: string) => Uint8Array.from(GZIP_MAGIC + text, (character) => character.charCodeAt(0));
const archiveOf = (text: string, type = 'application/gzip') =>
	new Response(gzipped(text), { headers: { 'content-type': type } });
const textOf = async (archive: Blob) => {
	const [first, second, ...rest] = new Uint8Array(await archive.arrayBuffer());
	expect([first, second]).toEqual([0x1f, 0x8b]);
	return String.fromCharCode(...rest);
};

describe('fetchComponentArchive', () => {
	it('asks for the streamed archive and returns its bytes', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } }),
		);
		vi.stubGlobal('fetch', fetchMock);

		const archive = await fetchComponentArchive(args);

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

		const pending = fetchComponentArchive({ ...args, signal: caller.signal }).catch((caught: unknown) => caught);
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
			const timedOut = fetchComponentArchive({ ...args, signal: new AbortController().signal }).catch((
				caught: unknown,
			) => caught);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(await timedOut).toMatchObject({ name: 'TimeoutError' });

			const caller = new AbortController();
			const closed = fetchComponentArchive({ ...args, signal: caller.signal }).catch((caught: unknown) => caught);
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

		await expect(fetchComponentArchive(args)).rejects.toThrow('needs a direct connection');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects with Harper's own words when it refuses", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"Project not found"}', { status: 404 })));

		await expect(fetchComponentArchive(args)).rejects.toMatchObject({
			name: 'HarperRefusalError',
			message: 'Project not found',
		});
	});

	it('rejects a JSON answer, which is the base64 shape it did not ask for', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response('{"payload":"…"}', { headers: { 'content-type': 'application/json' } })),
		);

		await expect(fetchComponentArchive(args)).rejects.toThrow('rather than an archive');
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
		send: (text: string) => source.enqueue(Uint8Array.from(text, (character) => character.charCodeAt(0))),
		end: () => source.close(),
		fail: (error: Error) => source.error(error),
		cancel,
	};
}

describe('downloadComponentArchive', () => {
	const answers = (response: Response) => {
		const fetchMock = vi.fn().mockResolvedValue(response);
		vi.stubGlobal('fetch', fetchMock);
		return fetchMock;
	};

	it('asks for the streamed archive and returns it whole', async () => {
		const fetchMock = answers(archiveOf('bytes'));

		const archive = await downloadComponentArchive(args);

		expect(await textOf(archive)).toBe('bytes');
		expect(archive.type).toBe('application/gzip');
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

	// A Harper that can't stream ignores `stream`. Asking it again would have it package the application twice.
	it.each(['application/json', 'Application/JSON; charset=utf-8'])(
		'decodes a base64 answer from the same request (%s)',
		async (type) => {
			const fetchMock = answers(
				new Response(JSON.stringify({ project: 'web', payload: btoa(`${GZIP_MAGIC}bytes`) }), {
					headers: { 'content-type': type },
				}),
			);

			const archive = await downloadComponentArchive(args);

			expect(await textOf(archive)).toBe('bytes');
			expect(archive.type).toBe('application/gzip');
			expect(fetchMock).toHaveBeenCalledOnce();
		},
	);

	it.each([
		['an answer with no archive in it', () => new Response('{"message":"ok"}'), 'held no archive'],
		['an answer that ends partway', () => new Response('{"payload":"H4sI'), 'held no archive'],
		['a payload the browser cannot decode', () => new Response('{"payload":"*"}'), 'too large for the browser'],
		['an answer too long for a string', () => {
			const response = new Response('{"payload":"…"}');
			vi.spyOn(Blob.prototype, 'text').mockRejectedValue(new DOMException('', 'NotReadableError'));
			return response;
		}, 'too large for the browser'],
	])('says what is wrong with %s', async (_what, response, message) => {
		const answer = response();
		answer.headers.set('content-type', 'application/json');
		answers(answer);

		await expect(downloadComponentArchive(args)).rejects.toThrow(message);
	});

	it('decodes nothing for a download cancelled while its base64 is read', async () => {
		answers(new Response('{"payload":"AAAA"}', { headers: { 'content-type': 'application/json' } }));
		const caller = new AbortController();
		vi.spyOn(Blob.prototype, 'text').mockImplementation(async () => {
			caller.abort(new Error('closed'));
			return '{"payload":"AAAA"}';
		});
		const decode = vi.spyOn(globalThis, 'atob');

		await expect(downloadComponentArchive({ ...args, signal: caller.signal })).rejects.toThrow('closed');
		expect(decode).not.toHaveBeenCalled();
	});

	it.each(['application/json', 'application/gzip'])('says so when the answer is empty (%s)', async (type) => {
		answers(new Response('', { headers: { 'content-type': type } }));

		await expect(downloadComponentArchive(args)).rejects.toThrow('held no archive');
	});

	it.each(['application/x-gzip', 'application/octet-stream', 'application/x-tar'])(
		'takes an archive a relay has labelled %s',
		async (type) => {
			answers(archiveOf('bytes', type));

			expect(await textOf(await downloadComponentArchive(args))).toBe('bytes');
		},
	);

	it.each(['text/html', 'application/gzip'])(
		'refuses a page that is no archive, whatever its type (%s)',
		async (type) => {
			answers(new Response('<html>sign in</html>', { headers: { 'content-type': type } }));

			await expect(downloadComponentArchive(args)).rejects.toThrow(`${type} rather than an archive`);
		},
	);

	it("rejects with Harper's words when it refuses", async () => {
		answers(new Response('{"error":"Project not found"}', { status: 404 }));

		await expect(downloadComponentArchive(args)).rejects.toMatchObject({
			name: 'HarperRefusalError',
			message: 'Project not found',
		});
	});

	it('reads only the start of a refusal, once', async () => {
		let sent = 0;
		const cancel = vi.fn();
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				sent += 16_384;
				controller.enqueue(new Uint8Array(16_384).fill(120));
			},
			cancel,
		});
		const response = new Response(body, { status: 403 });
		const clone = vi.spyOn(response, 'clone');
		answers(response);

		await expect(downloadComponentArchive(args)).rejects.toMatchObject({ message: 'x'.repeat(1000) });
		expect(sent).toBeLessThan(200_000);
		expect(cancel).toHaveBeenCalledOnce();
		expect(clone).not.toHaveBeenCalled();
	});

	it('returns no part of an archive that stops arriving', async () => {
		let archive!: ReturnType<typeof streamedArchive>;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init: RequestInit) => {
				archive = streamedArchive(init);
				return Promise.resolve(archive.response);
			}),
		);

		const pending = downloadComponentArchive(args).catch((caught: unknown) => caught);
		await vi.waitFor(() => expect(archive).toBeDefined());
		archive.send(`${GZIP_MAGIC}first half`);
		archive.fail(new TypeError('network error'));

		expect(await pending).toMatchObject({ message: expect.stringContaining('stopped partway') });
	});

	it('gives up on an answer that never starts, not on an archive that takes longer to arrive', async () => {
		vi.useFakeTimers();
		try {
			let archive!: ReturnType<typeof streamedArchive>;
			let answer = (_response: Response) => {};
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init: RequestInit) => {
					archive = streamedArchive(init);
					return new Promise((resolve, reject) => {
						answer = resolve;
						init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
					});
				}),
			);

			const slow = downloadComponentArchive(args);
			await vi.advanceTimersByTimeAsync(299_000);
			answer(archive.response);
			await vi.advanceTimersByTimeAsync(1_000_000);
			archive.send(`${GZIP_MAGIC}bytes`);
			archive.end();
			expect(await textOf(await slow)).toBe('bytes');

			const silent = downloadComponentArchive(args).catch((caught: unknown) => caught);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(await silent).toMatchObject({ name: 'TimeoutError' });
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
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => archiveOf('bytes'));
		vi.stubGlobal('fetch', fetchMock);
		return fetchMock;
	}

	it('waits until the instance is back, then sends once', async () => {
		const fetchMock = answerWithArchive();
		const release = markRestarting(['clu-1'], { reach: 'down', ttlMs: 60_000 });
		const download = downloadComponentArchive(args);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(fetchMock).not.toHaveBeenCalled();

		release();

		expect(await textOf(await download)).toBe('bytes');
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('does not wait for a rolling restart, which only the proxy refuses', async () => {
		const fetchMock = answerWithArchive();
		markContainerOpAccepted({ clusterId: 'clu-1', instanceIds: [], label: 'Restarting', allAtOnce: false });

		await downloadComponentArchive(args);

		expect(fetchMock).toHaveBeenCalledOnce();
	});
});

describe('an expired operation token', () => {
	const archiveResponse = () => archiveOf('bytes');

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

		expect(await textOf(archive)).toBe('bytes');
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

		await expect(fetchComponentArchive(args)).rejects.toThrow("Harper couldn't package web (status 401).");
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

			const outcome = fetchComponentArchive(args).catch((caught: unknown) => caught);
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
