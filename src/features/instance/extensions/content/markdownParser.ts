import type { ParsedMarkdown } from '@/features/instance/extensions/content/markdownParse';
import markdownWorkerUrl from '@/features/instance/extensions/content/markdownWorker?worker&url';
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
export const UNAVAILABLE = "Studio couldn't start reading it. Reloading the page may help.";
/** What a caller that stopped waiting is told, though it no longer listens. */
export const ABANDONED = 'Nothing is showing it.';

/** Where a parser gets its workers. */
export interface MarkdownWorkers {
	/** A new worker. It may throw, as a browser does for a script it won't run at all. */
	create(): Worker;
	/** Told that a worker failed to load or broke. */
	failed(): void;
}

/** What the worker is sent: a body, and how to read it. */
export interface MarkdownRequest {
	id: number;
	markdown: string;
	name: string | undefined;
	keepHtml: boolean;
}

interface Job extends MarkdownRequest {
	/** Every caller waiting on this body, so the read can stop once none are. */
	waiters: Set<(parsed: ParsedMarkdown) => void>;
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
	 * Without `workers` (a test DOM has none), a body is read in place, without a budget; only then is the
	 * parser loaded on the page.
	 */
	constructor(
		private readonly workers: MarkdownWorkers | undefined,
		private readonly budgetMs = MARKDOWN_PARSE_BUDGET_MS,
	) {}

	/**
	 * What a body reads as, or why it isn't drawn; it never rejects. Callers asking for the same body share one
	 * read. Once every one of them has aborted, the read is dropped from the queue, or its worker stopped.
	 */
	parse(markdown: string, name?: string, signal?: AbortSignal, keepHtml = false): Promise<ParsedMarkdown> {
		if (!this.workers) {
			return import('@/features/instance/extensions/content/markdownParse').then(
				({ parseMarkdown }) => parseMarkdown(markdown, name, keepHtml),
				(): ParsedMarkdown => ({ refused: UNAVAILABLE }),
			);
		}
		return new Promise((resolve) => {
			if (signal?.aborted) {
				resolve({ refused: ABANDONED });
				return;
			}
			const shared = [this.current, ...this.queue].find((job) =>
				job?.markdown === markdown && job.name === name && job.keepHtml === keepHtml
			);
			const job = shared ?? { id: this.nextId++, markdown, name, keepHtml, waiters: new Set() };
			job.waiters.add(resolve);
			signal?.addEventListener('abort', () => {
				if (job.waiters.delete(resolve)) {
					resolve({ refused: ABANDONED });
					// Not at once: a section drawn again straight away, as React's Strict Mode draws one, keeps it.
					queueMicrotask(() => this.abandon(job));
				}
			}, { once: true });
			if (!shared) {
				this.queue.push(job);
				this.next();
			}
		});
	}

	private next(): void {
		if (this.current) {
			return;
		}
		let job = this.queue.shift();
		// A body whose sections have all gone, as when a page of them closes, is dropped unread. Left to
		// abandon, a microtask later, it would be started first, and each body queued would get a worker
		// only to stop it. A section drawn again at once (Strict Mode) asks before this can run, so keeps it.
		while (job && !job.waiters.size) {
			job = this.queue.shift();
		}
		if (!job) {
			return;
		}
		this.current = job;
		let worker: Worker;
		try {
			worker = this.worker ?? this.start();
		} catch {
			// Refused before it could load, such as a script from another origin: no reload would help.
			this.finish({ refused: UNAVAILABLE });
			return;
		}
		this.timer = setTimeout(() => this.stop(worker, UNAVAILABLE), MARKDOWN_WORKER_START_MS);
		worker.postMessage(
			{ id: job.id, markdown: job.markdown, name: job.name, keepHtml: job.keepHtml } satisfies MarkdownRequest,
		);
	}

	private start(): Worker {
		const worker = this.workers!.create();
		worker.addEventListener(
			'message',
			(event: MessageEvent<MarkdownWorkerMessage>) => this.receive(worker, event.data),
		);
		worker.addEventListener('error', () => {
			if (worker === this.worker) {
				this.workers!.failed();
				this.stop(worker, UNAVAILABLE);
			}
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

	/** Lets go of a body no one waits for any longer, stopping its worker if it is being read. */
	private abandon(job: Job): void {
		if (job.waiters.size) {
			return;
		}
		if (job === this.current) {
			if (this.worker) {
				this.stop(this.worker, ABANDONED);
			}
		} else if (this.queue.includes(job)) {
			this.queue.splice(this.queue.indexOf(job), 1);
		}
	}

	/** Stops a worker that took too long, broke or isn't needed, refusing the body it held. */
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
		for (const resolve of job?.waiters ?? []) {
			resolve(parsed);
		}
		this.next();
	}
}

/**
 * Reloads the page for a worker that failed to load only when its script is gone, as after a deploy: the
 * browser is online, and the server answers 404 for it. Offline, or refused for any other reason (a network
 * error, a content security policy, a fault in the worker), a reload wouldn't help and offline would lose the
 * page, so the section only says it couldn't read the body.
 */
export async function reloadIfWorkerGone(url: string): Promise<void> {
	if (!navigator.onLine) {
		return;
	}
	try {
		const response = await fetch(url, { method: 'HEAD', cache: 'no-store' });
		if (response.status === 404) {
			reportPossibleStaleDeploy();
		}
	} catch {
		// Unreachable, so not a stale deploy.
	}
}

/** The parser every Markdown body on the page shares. */
export const markdownParser = new BoundedMarkdownParser(
	typeof Worker === 'undefined' ? undefined : {
		create: () => new Worker(markdownWorkerUrl, { type: 'module', name: 'markdown' }),
		failed: () => void reloadIfWorkerGone(markdownWorkerUrl),
	},
);
