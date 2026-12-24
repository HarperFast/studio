import { errorHandler } from '@/react-query/queryClient';
import { AxiosError } from 'axios';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { SecretsOperationError } from '../api/instance/secrets/secrets';
import { beforeSend } from './beforeSend';
import { DatadogErrorEvent } from './shouldKeepEvent';

/**
 * Runs `beforeSend` inside the installed SDK's own error collection and assembly, because which of
 * its writes survive is decided there (`limitModification`), not by the hook. The modules are
 * internal, so an SDK bump that moves them fails here first: re-check the allowlist, don't just
 * repoint the paths.
 */
const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@datadog/browser-rum'));
const rumCore = (path: string) => sdkRequire(`@datadog/browser-rum-core/cjs/domain/${path}`);
const { BufferedDataType, initConsoleObservable } = createRequire(
	sdkRequire.resolve('@datadog/browser-rum-core'),
)('@datadog/browser-core');

interface SentEvent extends DatadogErrorEvent {
	error: { message: string; causes?: { message: string; stack?: string }[] };
}

function assemble(hook: (event: SentEvent) => boolean) {
	const { LifeCycle, LifeCycleEventType } = rumCore('lifeCycle.js');
	const lifeCycle = new LifeCycle();
	const events: SentEvent[] = [];
	const hooks = rumCore('hooks.js').createHooks();
	// Every real event has one, from the SDK's global context; without it, assembly throws on a console error.
	hooks.assembleEventDefaults.register(() => ({ context: {} }));
	lifeCycle.subscribe(LifeCycleEventType.RUM_EVENT_COLLECTED, (event: SentEvent) => events.push(event));
	rumCore('assembly.js').startRumAssembly(
		{ beforeSend: hook },
		lifeCycle,
		hooks,
		() => {},
		100,
	);
	return { lifeCycle, events };
}

function sent(error: Error, hook: (event: SentEvent) => boolean) {
	const { lifeCycle, events } = assemble(hook);
	rumCore('error/errorCollection.js').doStartErrorCollection(lifeCycle).addError({
		error,
		context: {},
		startClocks: { relative: 0, timeStamp: Date.now() },
	});
	return events;
}

/** What the SDK sends for whatever `run` writes to `console.error`. */
function sentFromConsole(run: () => void) {
	const { lifeCycle, events } = assemble(beforeSend);
	const silenced = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	let console$: { unsubscribe: () => void } | undefined;
	rumCore('error/errorCollection.js').startErrorCollection(lifeCycle, {
		subscribe: (notify: (entry: unknown) => void) => {
			console$ = initConsoleObservable(['error']).subscribe((data: unknown) =>
				notify({ type: BufferedDataType.CONSOLE, data })
			);
		},
	});
	try {
		run();
	} finally {
		console$?.unsubscribe();
		silenced.mockRestore();
	}
	return events;
}

/** A stack the SDK parses into Studio-hosted frames, so only the text under test can need redaction. */
function withStudioStack<T extends Error>(error: T) {
	error.stack =
		`${error.name}: ${error.message}\n    at fb (https://fabric.harper.fast/assets/index-Dcf_w9Ns.js:26:1557)`;
	return error;
}

function thrown(name: string, message: string, cause?: Error) {
	const error = new Error(message, { cause });
	error.name = name;
	return withStudioStack(error);
}

const idle = 'The stream went idle before completing.';

describe('beforeSend in the RUM SDK pipeline', () => {
	it('sends an error whose cause needs no redaction, cause and all', () => {
		const events = sent(
			thrown('SSEInconclusiveError', idle, thrown('AbortError', 'BodyStreamBuffer was aborted')),
			beforeSend,
		);
		expect(events).toHaveLength(1);
		expect(events[0].error.causes?.[0].message).toBe('BodyStreamBuffer was aborted');
	});

	it('sends nothing for an error whose cause would need redaction', () => {
		const cause = thrown('Error', 'Failed to clone https://github.com/acme-corp/billing-service.git');
		expect(sent(thrown('SSEInconclusiveError', idle, cause), beforeSend)).toEqual([]);
	});

	// The premise of dropping rather than rewriting. If this fails, the SDK now keeps a rewritten
	// cause, and `beforeSend` could redact causes in place instead of withholding their event.
	it('undoes a beforeSend rewrite of a cause', () => {
		const cause = thrown('Error', 'Failed to clone acme-corp/billing');
		const events = sent(thrown('Error', 'Deploy failed', cause), (event) => {
			event.error.message = 'rewritten';
			event.error.causes![0].message = 'rewritten';
			return true;
		});
		expect(events[0].error.message).toBe('rewritten');
		expect(events[0].error.causes?.[0].message).toBe('Failed to clone acme-corp/billing');
	});

	it('sends nothing for an unanswered request, logged by React Query or caught by an error boundary', () => {
		const unanswered = withStudioStack(new AxiosError('Network Error', AxiosError.ERR_NETWORK));
		expect(sentFromConsole(() => errorHandler(unanswered))).toEqual([]);
		expect(sent(unanswered, beforeSend)).toEqual([]);
	});

	it('sends a request Harper answered with an error, under the name and message the filter reads', () => {
		const refused = withStudioStack(new AxiosError('Request failed with status code 503', AxiosError.ERR_BAD_RESPONSE));
		const events = sentFromConsole(() => errorHandler(refused));
		expect(events).toHaveLength(1);
		expect(events[0].error).toMatchObject({
			type: 'AxiosError',
			source: 'console',
			message: 'AxiosError: Request failed with status code 503',
		});
	});

	it('withholds a failed secrets operation by the type the SDK reads off the thrown class', () => {
		const events = sent(
			withStudioStack(new SecretsOperationError("No secret found with name 'ACME_STRIPE_KEY'")),
			beforeSend,
		);
		expect(events).toHaveLength(1);
		expect(events[0].error.message).toBe('Harper reported an operation failure (server message withheld).');
	});
});
