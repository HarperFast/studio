import { TOO_DEEP } from '@/features/instance/extensions/content/markdownParse';
import {
	BoundedMarkdownParser,
	MARKDOWN_PARSE_BUDGET_MS,
	type MarkdownWorkerMessage,
	TOO_SLOW,
} from '@/features/instance/extensions/content/markdownParser';
import { reportPossibleStaleDeploy } from '@/lib/installStaleDeployReload';
import { Worker as NodeWorker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

const fakeParser = () => new BoundedMarkdownParser(() => new FakeWorker() as unknown as Worker);
const hast = { type: 'root' as const, children: [] };

describe('BoundedMarkdownParser', () => {
	afterEach(() => {
		FakeWorker.made = [];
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

	it('refuses a body whose worker fails to load, which may be a stale deploy', async () => {
		const parser = fakeParser();
		const body = parser.parse('# One');
		FakeWorker.made[0].dispatchEvent(new Event('error'));
		expect(await body).toMatchObject({ refused: expect.stringContaining("couldn't start reading it") });
		expect(FakeWorker.made[0].terminated).toBe(true);
		expect(reportPossibleStaleDeploy).toHaveBeenCalled();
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
	const parser = new BoundedMarkdownParser(() => new ThreadWorker() as unknown as Worker);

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

	// Each took seconds to parse on the page's thread. Read where they can be stopped, each is refused once
	// it has taken the budget, and the page's thread never waits on it.
	it.each<[string, string]>([
		['nested strikethrough', `${repeat('~a ', 3_300)}x${repeat(' a~', 3_300)}`],
		['runs of double tildes', `${repeat('~~a ', 2_400)}x${repeat(' a~~', 2_400)}`],
		['images nested in images, their brackets in code spans', `${repeat('![`]`', 1_900)}a${repeat('](u)', 1_900)}`],
		['alternating emphasis', `${repeat('*_', 4_999)}a${repeat('_*', 4_999)}`],
		['a run of stars', `${repeat('*', 9_999)}a${repeat('*', 9_999)}`],
		['a run of underscores', `${repeat('_', 9_999)}a${repeat('_', 9_999)}`],
		['emphasis opened word by word', `${repeat('*a ', 3_000)}${repeat('a* ', 3_000)}`],
		['stars that underscores never close', repeat('*a a_ ', 3_000)],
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
});
