import { TOO_DEEP } from '@/features/instance/extensions/content/markdownParse';
import {
	ABANDONED,
	BoundedMarkdownParser,
	MARKDOWN_PARSE_BUDGET_MS,
	type MarkdownWorkerMessage,
	reloadIfWorkerGone,
	TOO_SLOW,
	UNAVAILABLE,
} from '@/features/instance/extensions/content/markdownParser';
import { reportPossibleStaleDeploy } from '@/lib/installStaleDeployReload';
import { Worker as NodeWorker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/installStaleDeployReload', () => ({ reportPossibleStaleDeploy: vi.fn() }));

/** A worker that answers only as a test tells it to, recording what it was sent. */
class FakeWorker extends EventTarget {
	static made: FakeWorker[] = [];
	readonly sent: { id: number; markdown: string }[] = [];
	terminated = false;

	constructor() {
		super();
		FakeWorker.made.push(this);
	}

	postMessage(message: { id: number; markdown: string }) {
		this.sent.push(message);
	}

	terminate() {
		this.terminated = true;
	}

	answer(message: MarkdownWorkerMessage) {
		this.dispatchEvent(new MessageEvent('message', { data: message }));
	}
}

const failed = vi.fn();
const fakeParser = () => new BoundedMarkdownParser({ create: () => new FakeWorker() as unknown as Worker, failed });
const hast = { type: 'root' as const, children: [] };

describe('BoundedMarkdownParser', () => {
	afterEach(() => {
		FakeWorker.made = [];
		failed.mockClear();
		vi.useRealTimers();
	});

	it('reads bodies one at a time in one worker, timing each from when the worker starts on it', async () => {
		vi.useFakeTimers();
		const parser = fakeParser();
		const first = parser.parse('# One');
		const second = parser.parse('# Two');
		const [worker] = FakeWorker.made;
		expect(worker.sent.map(({ markdown }) => markdown)).toEqual(['# One']);
		// Loading the worker and waiting its turn don't count against the budget.
		vi.advanceTimersByTime(5 * MARKDOWN_PARSE_BUDGET_MS);
		worker.answer({ id: worker.sent[0].id, started: true });
		vi.advanceTimersByTime(MARKDOWN_PARSE_BUDGET_MS - 1);
		worker.answer({ id: worker.sent[0].id, result: { hast } });
		expect(await first).toEqual({ hast });
		expect(worker.sent.map(({ markdown }) => markdown)).toEqual(['# One', '# Two']);
		worker.answer({ id: worker.sent[1].id, started: true });
		worker.answer({ id: worker.sent[1].id, result: { refused: TOO_DEEP } });
		expect(await second).toEqual({ refused: TOO_DEEP });
		expect(FakeWorker.made).toHaveLength(1);
		expect(worker.terminated).toBe(false);
	});

	it('refuses a body that takes too long, stopping its worker and starting a fresh one for the next', async () => {
		vi.useFakeTimers();
		const parser = fakeParser();
		const slow = parser.parse('*_'.repeat(4_999));
		const next = parser.parse('# Next');
		const [stuck] = FakeWorker.made;
		stuck.answer({ id: stuck.sent[0].id, started: true });
		vi.advanceTimersByTime(MARKDOWN_PARSE_BUDGET_MS);
		expect(await slow).toEqual({ refused: TOO_SLOW });
		expect(stuck.terminated).toBe(true);
		// An answer from the stopped worker is ignored.
		stuck.answer({ id: stuck.sent[0].id, result: { hast } });
		const fresh = FakeWorker.made[1];
		expect(fresh.sent.map(({ markdown }) => markdown)).toEqual(['# Next']);
		fresh.answer({ id: fresh.sent[0].id, started: true });
		fresh.answer({ id: fresh.sent[0].id, result: { hast } });
		expect(await next).toEqual({ hast });
	});

	it('refuses a body whose worker fails to load, saying so', async () => {
		const parser = fakeParser();
		const body = parser.parse('# One');
		FakeWorker.made[0].dispatchEvent(new Event('error'));
		expect(await body).toEqual({ refused: UNAVAILABLE });
		expect(FakeWorker.made[0].terminated).toBe(true);
		expect(failed).toHaveBeenCalledTimes(1);
	});

	it('refuses every body, and keeps reading, when a worker throws as it is made', async () => {
		let throws = true;
		const parser = new BoundedMarkdownParser({
			create: () => {
				if (throws) {
					throw new DOMException('Script from another origin', 'SecurityError');
				}
				return new FakeWorker() as unknown as Worker;
			},
			failed,
		});
		expect(await parser.parse('# One')).toEqual({ refused: UNAVAILABLE });
		expect(await parser.parse('# Two')).toEqual({ refused: UNAVAILABLE });
		// Not a deploy's missing script, so nothing to reload for.
		expect(failed).not.toHaveBeenCalled();
		throws = false;
		const three = parser.parse('# Three');
		const [worker] = FakeWorker.made;
		worker.answer({ id: worker.sent[0].id, started: true });
		worker.answer({ id: worker.sent[0].id, result: { hast } });
		expect(await three).toEqual({ hast });
	});

	it('reads a body once for every section showing it', async () => {
		const parser = fakeParser();
		const first = parser.parse('# Same', 'Setup');
		const second = parser.parse('# Same', 'Setup');
		const other = parser.parse('# Same', 'Other');
		const [worker] = FakeWorker.made;
		worker.answer({ id: worker.sent[0].id, started: true });
		worker.answer({ id: worker.sent[0].id, result: { hast } });
		expect(await first).toEqual({ hast });
		expect(await second).toEqual({ hast });
		expect(worker.sent.map(({ markdown }) => markdown)).toEqual(['# Same', '# Same']);
		worker.answer({ id: worker.sent[1].id, started: true });
		worker.answer({ id: worker.sent[1].id, result: { hast } });
		expect(await other).toEqual({ hast });
	});

	it('lets go of a body no section waits for: dropped if queued, its worker stopped if being read', async () => {
		const parser = fakeParser();
		const reading = new AbortController();
		const queued = new AbortController();
		void parser.parse('# Gone', undefined, reading.signal);
		void parser.parse('# Also gone', undefined, queued.signal);
		const kept = parser.parse('# Kept');
		const [first] = FakeWorker.made;
		first.answer({ id: first.sent[0].id, started: true });
		queued.abort();
		reading.abort();
		await Promise.resolve();
		expect(first.terminated).toBe(true);
		const fresh = FakeWorker.made[1];
		expect(fresh.sent.map(({ markdown }) => markdown)).toEqual(['# Kept']);
		fresh.answer({ id: fresh.sent[0].id, started: true });
		fresh.answer({ id: fresh.sent[0].id, result: { hast } });
		expect(await kept).toEqual({ hast });
	});

	it('starts no worker for queued bodies that went with the one being read, as when part of a page closes', async () => {
		const parser = fakeParser();
		const sections = Array.from({ length: 4 }, () => new AbortController());
		const gone = sections.map((section, at) => parser.parse(`# Gone ${at}`, undefined, section.signal));
		const kept = parser.parse('# Kept');
		const [first] = FakeWorker.made;
		first.answer({ id: first.sent[0].id, started: true });
		// The body being read goes first, so its worker stops before the queued bodies are let go.
		for (const section of sections) {
			section.abort();
		}
		expect(await Promise.all(gone)).toEqual(Array(4).fill({ refused: ABANDONED }));
		await Promise.resolve();
		expect(first.terminated).toBe(true);
		expect(FakeWorker.made).toHaveLength(2);
		const fresh = FakeWorker.made[1];
		expect(fresh.sent.map(({ markdown }) => markdown)).toEqual(['# Kept']);
		fresh.answer({ id: fresh.sent[0].id, started: true });
		fresh.answer({ id: fresh.sent[0].id, result: { hast } });
		expect(await kept).toEqual({ hast });
	});

	it('keeps reading a body a section stops waiting for and asks for again at once, as Strict Mode does', async () => {
		const parser = fakeParser();
		const strict = new AbortController();
		void parser.parse('# One', undefined, strict.signal);
		strict.abort();
		const again = parser.parse('# One');
		await Promise.resolve();
		const [worker] = FakeWorker.made;
		expect(worker.terminated).toBe(false);
		worker.answer({ id: worker.sent[0].id, started: true });
		worker.answer({ id: worker.sent[0].id, result: { hast } });
		expect(await again).toEqual({ hast });
		expect(worker.sent).toHaveLength(1);
	});

	it('refuses a body whose worker never starts on it', async () => {
		vi.useFakeTimers();
		const body = fakeParser().parse('# One');
		vi.advanceTimersByTime(10_000);
		expect(await body).toMatchObject({ refused: expect.stringContaining("couldn't start reading it") });
	});

	it('reads in place where there are no workers, as in a test DOM', async () => {
		expect(await new BoundedMarkdownParser(undefined).parse('>'.repeat(100))).toEqual({ refused: TOO_DEEP });
	});
});

describe('reloadIfWorkerGone', () => {
	const fetch = vi.fn<typeof globalThis.fetch>();
	beforeEach(() => {
		vi.stubGlobal('fetch', fetch);
		vi.stubGlobal('navigator', { onLine: true });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		fetch.mockReset();
		vi.mocked(reportPossibleStaleDeploy).mockClear();
	});

	it('reloads for a worker whose script the server says is gone, as after a deploy', async () => {
		fetch.mockResolvedValue(new Response(null, { status: 404 }));
		await reloadIfWorkerGone('/assets/markdownWorker-old.js');
		expect(fetch).toHaveBeenCalledWith('/assets/markdownWorker-old.js', { method: 'HEAD', cache: 'no-store' });
		expect(reportPossibleStaleDeploy).toHaveBeenCalledTimes(1);
	});

	it.each<[string, () => void]>([
		["offline, which a reload would swap for the browser's offline page", () => {
			vi.stubGlobal('navigator', { onLine: false });
		}],
		['when the script is there, as when a policy or a fault stopped the worker', () => {
			fetch.mockResolvedValue(new Response(null, { status: 200 }));
		}],
		['when the server fails', () => {
			fetch.mockResolvedValue(new Response(null, { status: 503 }));
		}],
		['when the network fails', () => {
			fetch.mockRejectedValue(new TypeError('Failed to fetch'));
		}],
	])('only says so %s', async (_label, arrange) => {
		arrange();
		await reloadIfWorkerGone('/assets/markdownWorker-old.js');
		expect(reportPossibleStaleDeploy).not.toHaveBeenCalled();
	});
});

/**
 * markdownWorker.ts in a real thread, so a slow body really runs on while the test's thread waits. Node strips
 * the modules' types, Studio's own imports resolve as Vite resolves them, and the thread's port stands in for
 * the worker's `self`, passing on what it's sent once the worker has loaded.
 */
const SOURCE = new URL('../../../../', import.meta.url).href;
const WORKER_CODE = `
const { registerHooks } = require('node:module');
const { parentPort } = require('node:worker_threads');
registerHooks({
	resolve: (specifier, context, nextResolve) =>
		nextResolve(specifier.startsWith('@/') ? ${
	JSON.stringify(SOURCE)
} + specifier.slice(2) + '.ts' : specifier, context),
});
globalThis.self = Object.assign(new EventTarget(), { postMessage: (message) => parentPort.postMessage(message) });
import(${JSON.stringify(new URL('./markdownWorker.ts', import.meta.url).href)}).then(() => {
	parentPort.on('message', (data) => self.dispatchEvent(new MessageEvent('message', { data })));
});
`;

class ThreadWorker extends EventTarget {
	private readonly thread = new NodeWorker(WORKER_CODE, { eval: true });

	constructor() {
		super();
		this.thread.on('message', (data) => this.dispatchEvent(new MessageEvent('message', { data })));
		this.thread.on('error', () => this.dispatchEvent(new Event('error')));
	}

	postMessage(message: unknown) {
		this.thread.postMessage(message);
	}

	terminate() {
		void this.thread.terminate();
	}
}

describe('BoundedMarkdownParser in a thread', () => {
	const repeat = (text: string, times: number) => text.repeat(times);
	const parser = new BoundedMarkdownParser({ create: () => new ThreadWorker() as unknown as Worker, failed });

	/** Reads a body, noting the longest this thread went without running a timer meanwhile. */
	async function parseWatching(markdown: string) {
		let last = performance.now();
		let longestStall = 0;
		const ticks = setInterval(() => {
			const now = performance.now();
			longestStall = Math.max(longestStall, now - last);
			last = now;
		}, 10);
		const started = performance.now();
		try {
			return { parsed: await parser.parse(markdown), took: performance.now() - started, longestStall };
		} finally {
			clearInterval(ticks);
		}
	}

	it('reads an ordinary body', async () => {
		const { parsed } = await parseWatching('# Setup\n\nSome **bold** text and a [link](https://example.com).');
		expect(parsed).toMatchObject({ hast: { type: 'root' } });
	}, 20_000);

	// Each takes one to four seconds to parse within a manifest's 20,000 characters, as the page did before
	// it read in a worker. Read where they can be stopped, each is refused once it has taken the budget, and
	// the page's thread never waits on it. Each is long enough to take about three seconds unbounded (on an
	// Apple M-series laptop), ten times the budget, so faster hardware still can't read it in time; those
	// marked are longer than a manifest holds to get there.
	it.each<[string, string]>([
		['nested strikethrough', `${repeat('~a ', 3_300)}x${repeat(' a~', 3_300)}`],
		['runs of double tildes (longer)', `${repeat('~~a ', 3_600)}x${repeat(' a~~', 3_600)}`],
		['images nested in images, their brackets in code spans', `${repeat('![`]`', 2_200)}a${repeat('](u)', 2_200)}`],
		['alternating emphasis (longer)', `${repeat('*_', 8_000)}a${repeat('_*', 8_000)}`],
		['a run of stars', `${repeat('*', 9_999)}a${repeat('*', 9_999)}`],
		['a run of underscores', `${repeat('_', 9_999)}a${repeat('_', 9_999)}`],
		['emphasis opened word by word', `${repeat('*a ', 3_333)}${repeat('a* ', 3_333)}`],
		['stars that underscores never close (longer)', repeat('*a a_ ', 8_000)],
		['images nested in images', `${repeat('![', 4_000)}a${repeat('](x)', 3_000)}`],
	])('refuses %s as too slow, without stalling the page', async (_label, markdown) => {
		const { parsed, took, longestStall } = await parseWatching(markdown);
		expect(parsed).toEqual({ refused: TOO_SLOW });
		// The budget, and a fresh worker's start after the last body's was stopped.
		expect(took).toBeLessThan(MARKDOWN_PARSE_BUDGET_MS + 2_000);
		expect(longestStall).toBeLessThan(250);
	}, 20_000);

	it('reads the next body in a fresh worker after one is stopped', async () => {
		await parseWatching(`${repeat('*_', 4_999)}a${repeat('_*', 4_999)}`);
		expect((await parseWatching('Plain text.')).parsed).toMatchObject({ hast: { type: 'root' } });
	}, 20_000);

	it('reads one body both ways at once, with its raw HTML as text and without it', async () => {
		const [kept, dropped] = await Promise.all([
			parser.parse('Use <port>.', undefined, undefined, true),
			parser.parse('Use <port>.'),
		]);
		expect(JSON.stringify(kept)).toContain('<port>');
		expect(JSON.stringify(dropped)).not.toContain('<port>');
	}, 20_000);
});
