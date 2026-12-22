import { afterEach, describe, expect, it, vi } from 'vitest';

const connection = vi.hoisted(() => ({ mode: 'direct' as 'direct' | 'proxy' }));

vi.mock('@/integrations/api/sse/resolveInstanceConnection', () => ({
	resolveInstanceConnection: () => ({
		url: 'https://host:9925/',
		headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: 'Bearer t' },
		credentials: 'same-origin' as RequestCredentials,
		mode: connection.mode,
	}),
}));

import {
	ArchiveNotStreamedError,
	downloadComponentArchive,
	fetchComponentArchive,
	supportsStreamedPackage,
} from './packageComponent';

afterEach(() => {
	vi.unstubAllGlobals();
	connection.mode = 'direct';
});

const args = { connection: { id: 'clu-1' as const }, project: 'web', skipNodeModules: true };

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

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A streamed archive whose chunks the test sends, which errors as a real fetch body does when its request aborts. */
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
	const file = { name: 'web.tar.gz', createWritable } as unknown as FileSystemFileHandle;
	return { file, createWritable, sink, written };
}

describe('downloadComponentArchive', () => {
	it('asks for the streamed archive and returns it whole without a file to write', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } }),
		);
		vi.stubGlobal('fetch', fetchMock);

		const archive = await downloadComponentArchive(args);

		expect(await archive?.text()).toBe('gzip-bytes');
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

	// A cluster address can reach a node older than the one whose version was read. Decoding its answer is what
	// crashed the tab in #1591, and the modal showed no caution for it.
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

	it('refuses Fabric Connect before any request', async () => {
		connection.mode = 'proxy';
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		await expect(downloadComponentArchive(args)).rejects.toThrow('needs a direct connection');
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
