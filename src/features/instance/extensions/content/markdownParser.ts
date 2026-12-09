import type { ParsedMarkdown } from '@/features/instance/extensions/content/markdownParse';
import { reportPossibleStaleDeploy } from '@/lib/installStaleDeployReload';

/**
 * `markdown`: reads bodies off the page's thread, one at a time in one worker, each within a time budget.
 * Parsing cost can't be told from a body's text (markdownParse.ts), so a body that takes longer than the
 * budget is refused with a note, and its worker, which may be stuck in that parse, is stopped; the next body
 * gets a fresh one.
 */

/** How long a body may take to read, from when the worker starts on it. */
export const MARKDOWN_PARSE_BUDGET_MS = 300;
/** How long a worker may take to start on its first body: loading it, not reading. */
const MARKDOWN_WORKER_START_MS = 10_000;

export const TOO_SLOW = 'It takes Studio too long to read.';
const UNAVAILABLE = "Studio couldn't start reading it. Reloading the page may help.";

interface Job {
	id: number;
	markdown: string;
	name: string | undefined;
	resolve: (parsed: ParsedMarkdown) => void;
}

/** What the worker answers about a body: that it started on it, then what it read. */
export type MarkdownWorkerMessage = { id: number; started: true } | { id: number; result: ParsedMarkdown };

export class BoundedMarkdownParser {
	private worker: Worker | undefined;
	private readonly queue: Job[] = [];
	private current: Job | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private nextId = 0;

	/**
	 * Without `createWorker` (a test DOM has no workers), a body is read in place, without a budget; only then
	 * is the parser loaded on the page.
	 */
	constructor(
		private readonly createWorker: (() => Worker) | undefined,
		private readonly budgetMs = MARKDOWN_PARSE_BUDGET_MS,
	) {}

	parse(markdown: string, name?: string): Promise<ParsedMarkdown> {
		if (!this.createWorker) {
			return import('@/features/instance/extensions/content/markdownParse').then(({ parseMarkdown }) =>
				parseMarkdown(markdown, name)
			);
		}
		return new Promise((resolve) => {
			this.queue.push({ id: this.nextId++, markdown, name, resolve });
			this.next();
		});
	}

	private next(): void {
		const job = this.current ? undefined : this.queue.shift();
		if (!job) {
			return;
		}
		this.current = job;
		const worker = this.worker ?? this.start();
		this.timer = setTimeout(() => this.stop(worker, UNAVAILABLE), MARKDOWN_WORKER_START_MS);
		worker.postMessage({ id: job.id, markdown: job.markdown, name: job.name });
	}

	private start(): Worker {
		const worker = this.createWorker!();
		worker.addEventListener(
			'message',
			(event: MessageEvent<MarkdownWorkerMessage>) => this.receive(worker, event.data),
		);
		worker.addEventListener('error', () => {
			// A worker that fails to load may be a stale deploy's, whose chunk is gone.
			reportPossibleStaleDeploy();
			this.stop(worker, UNAVAILABLE);
		});
		worker.addEventListener('messageerror', () => this.stop(worker, UNAVAILABLE));
		this.worker = worker;
		return worker;
	}

	private receive(worker: Worker, message: MarkdownWorkerMessage): void {
		if (worker !== this.worker || message.id !== this.current?.id) {
			return;
		}
		if ('started' in message) {
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.stop(worker, TOO_SLOW), this.budgetMs);
		} else {
			this.finish(message.result);
		}
	}

	/** Stops a worker that took too long or broke, refusing the body it held. */
	private stop(worker: Worker, reason: string): void {
		if (worker !== this.worker) {
			return;
		}
		worker.terminate();
		this.worker = undefined;
		this.finish({ refused: reason });
	}

	private finish(parsed: ParsedMarkdown): void {
		clearTimeout(this.timer);
		const job = this.current;
		this.current = undefined;
		job?.resolve(parsed);
		this.next();
	}
}

/** The parser every Markdown body on the page shares. */
export const markdownParser = new BoundedMarkdownParser(
	typeof Worker === 'undefined'
		? undefined
		: () =>
			new Worker(new URL('./markdownWorker.ts', import.meta.url), {
				type: 'module',
				name: 'markdown',
			}),
);
