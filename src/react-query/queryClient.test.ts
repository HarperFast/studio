import { UnconfirmedWriteError } from '@/features/instance/extensions/dataSource';
import { ImportJobError, ImportJobUnconfirmedError } from '@/integrations/api/instance/database/getJob';
import { SealedOperationError, UnreadableSealedAnswerError } from '@/integrations/api/instance/sealedOperation';
import {
	RESTART_UNCONFIRMED_MESSAGE,
	RESTART_UNCONFIRMED_TITLE,
	RestartUnconfirmedError,
} from '@/integrations/api/instance/status/restartUnconfirmed';
import {
	OUTCOME_UNKNOWN_TITLE,
	ReadBackInconclusiveError,
	UNANSWERED_WRITE_MESSAGE,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';
import { markRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import { MutationObserver, QueryObserver } from '@tanstack/react-query';
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, MockInstance, vi } from 'vitest';
import { describeError, errorHandler, queryClient, queryErrorHandler, shouldToastOwnFailure } from './queryClient';
import { claimForRoute } from './routeQueryClaims';

// Mock the toast module
vi.mock('sonner', () => ({
	toast: {
		error: vi.fn().mockReturnValue({
			dismiss: vi.fn(),
		}),
		dismiss: vi.fn(),
	},
}));

describe('errorHandler', () => {
	let consoleMock: MockInstance<Console['error']>;

	beforeEach(() => {
		vi.clearAllMocks();
		consoleMock = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => {
		// mockRestore (not mockReset) un-installs the spy so the global
		// render-phase-update tripwire's console.error wrapper is back in place
		// at teardown — mockReset leaves a swallowing no-op spy installed, which
		// the tripwire self-check (failOnRenderPhaseUpdate #1520) flags.
		consoleMock.mockRestore();
	});

	it('should display default error message when no specific error info is available', () => {
		// Call errorHandler with a generic error
		errorHandler(new Error());
		expect(consoleMock).toHaveBeenCalled();

		// Verify toast.error was called with the default message
		expect(toast.error).toHaveBeenCalledWith('Error', {
			description: 'We had some trouble!',
			action: {
				label: 'Dismiss',
				onClick: expect.any(Function),
			},
		});
	});

	it('should display error message from axios error.response.data.error', () => {
		// Create a mock Axios error with error property
		const axiosError = {
			response: {
				data: {
					error: 'Specific API error message',
				},
			},
		} as AxiosError<{ error?: string; message?: string }>;

		// Call errorHandler with the axios error
		errorHandler(axiosError);

		// Verify toast.error was called with the specific error message
		expect(toast.error).toHaveBeenCalledWith('Error', {
			description: 'Specific API error message',
			action: {
				label: 'Dismiss',
				onClick: expect.any(Function),
			},
		});
	});

	it('should display a string error message', () => {
		// Call errorHandler with a generic error
		errorHandler('String error message');

		// Verify toast.error was called with the default message
		expect(toast.error).toHaveBeenCalledWith('Error', {
			description: 'String error message',
			action: {
				label: 'Dismiss',
				onClick: expect.any(Function),
			},
		});
	});

	it('should display error message from axios error.response.data.message', () => {
		// Create a mock Axios error with message property
		const axiosError = {
			response: {
				data: {
					message: 'API message error',
				},
			},
		} as AxiosError<{ error?: string; message?: string }>;

		// Call errorHandler with the axios error
		errorHandler(axiosError);

		// Verify toast.error was called with the specific error message
		expect(toast.error).toHaveBeenCalledWith('Error', {
			description: 'API message error',
			action: {
				label: 'Dismiss',
				onClick: expect.any(Function),
			},
		});
	});

	// Feature code (e.g. the Import Data modal) intentionally has no per-mutation onError:
	// the MutationCache routes every mutation error through errorHandler. This pins that
	// wiring so removing it doesn't silently drop all mutation error feedback.
	it('is invoked for failing mutations via the global MutationCache', async () => {
		const observer = new MutationObserver(queryClient, {
			mutationFn: () => Promise.reject(new Error('Import failed: the CSV was malformed')),
		});
		await expect(observer.mutate()).rejects.toThrow('the CSV was malformed');
		expect(toast.error).toHaveBeenCalledWith(
			'Import failed',
			expect.objectContaining({ description: expect.stringContaining('the CSV was malformed') }),
		);
	});

	// A mutation can opt out of the global toast to render its own error UX (e.g. the cloud login
	// flow redirects an unverified user instead of dead-ending on a red toast).
	it('skips the global toast when the mutation sets meta.skipGlobalErrorToast', async () => {
		const observer = new MutationObserver(queryClient, {
			mutationFn: () => Promise.reject(new Error('handled elsewhere')),
			meta: { skipGlobalErrorToast: true },
		});
		await expect(observer.mutate()).rejects.toThrow('handled elsewhere');
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('should display error message from generic error.message', () => {
		// Create a generic error with message property
		const genericError = {
			message: 'Generic error message',
		};

		// Call errorHandler with the generic error
		errorHandler(genericError);

		// Verify toast.error was called with the specific error message
		expect(toast.error).toHaveBeenCalledWith('Error', {
			description: 'Generic error message',
			action: {
				label: 'Dismiss',
				onClick: expect.any(Function),
			},
		});
	});

	it('extracts the nested message when response.data.error is a structured object (#1426)', () => {
		const axiosError = {
			response: {
				data: {
					error: { message: 'npm install exited with code 1', code: 'ERR_INSTALL' },
				},
			},
		} as AxiosError<{ error?: unknown; message?: unknown }>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: 'npm install exited with code 1' }),
		);
	});

	it('never shows "[object Object]" for a structured error without a nested message', () => {
		const axiosError = {
			response: {
				data: {
					error: { code: 500 },
				},
			},
		} as AxiosError<{ error?: unknown; message?: unknown }>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: '{"code":500}' }),
		);
	});

	it('collapses repeated 403s onto one toast id (RUM 2026-07-27)', () => {
		const forbidden = {
			response: { status: 403, data: 'Forbidden' },
		} as AxiosError<string>;

		errorHandler(forbidden);
		errorHandler(forbidden);

		// A stable id means sonner replaces the toast instead of stacking — one
		// session produced 525 of these in under an hour before polling was capped.
		expect(toast.error).toHaveBeenCalledTimes(2);
		for (const call of (toast.error as unknown as { mock: { calls: unknown[][] } }).mock.calls) {
			expect(call[1]).toEqual(expect.objectContaining({ id: 'request-forbidden' }));
		}
	});

	it('leaves non-403, non-timeout errors un-collapsed so distinct failures all show', () => {
		errorHandler({ response: { status: 500, data: 'Server Error' } } as AxiosError<string>);

		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ id: undefined }),
		);
	});

	// Harper 5 REST errors are RFC 9457 Problem Details objects; before these mappings every
	// v5 error toasted the generic "We had some trouble!".
	type ProblemDetails = {
		type?: string;
		code?: unknown;
		title?: string;
		status?: number;
		detail?: string;
		instance?: string;
	};

	it('maps an RFC 9457 body (Harper 5) to code → title, title → description', () => {
		const axiosError = {
			response: {
				data: {
					type: 'error:ClientError',
					code: 'ClientError',
					title: 'Not allowed',
					status: 403,
					instance: '/Cluster/clu-123',
				},
			},
		} as AxiosError<ProblemDetails>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'ClientError',
			expect.objectContaining({ description: 'Not allowed' }),
		);
	});

	it('does not colon-split an RFC 9457 title that contains a colon', () => {
		const axiosError = {
			response: {
				data: { code: 'ClientError', title: 'Plan not found: plan-123', status: 400 },
			},
		} as AxiosError<ProblemDetails>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'ClientError',
			expect.objectContaining({ description: 'Plan not found: plan-123' }),
		);
	});

	it('titles a 402 as a payment problem rather than by its error class', () => {
		const message = 'This cluster was stopped because a payment failed. Update the payment method to start it again.';
		const axiosError = {
			response: {
				status: 402,
				data: { type: 'error:ClientError', code: 'ClientError', title: message, status: 402 },
			},
		} as AxiosError<ProblemDetails>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'Payment required',
			expect.objectContaining({ description: message }),
		);
	});

	it('appends the RFC 9457 detail to the description when present', () => {
		const axiosError = {
			response: {
				data: { code: 'AccessViolation', title: 'Not authorized', detail: 'Requires the org admin role', status: 403 },
			},
		} as AxiosError<ProblemDetails>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'AccessViolation',
			expect.objectContaining({ description: 'Not authorized: Requires the org admin role' }),
		);
	});

	it('falls back to the generic title when an RFC 9457 body has no usable code', () => {
		const axiosError = {
			response: {
				data: { code: 500, title: 'Internal error', status: 500 },
			},
		} as AxiosError<ProblemDetails>;

		errorHandler(axiosError);

		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: 'Internal error' }),
		);
	});
});

describe('queryErrorHandler', () => {
	const networkError = new AxiosError('Network Error', 'ERR_NETWORK');
	const queryFor = (queryKey: unknown[]) => ({ queryKey }) as unknown as Parameters<typeof queryErrorHandler>[1];

	beforeEach(() => {
		vi.clearAllMocks();
		resetRestartTracker();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(console, 'debug').mockImplementation(() => undefined);
	});
	afterEach(() => {
		resetRestartTracker();
		vi.restoreAllMocks();
	});

	it("leaves a 403 to a query that reads Harper's refusal as an answer, and toasts its other failures", () => {
		const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
		const forbidden = new AxiosError('Forbidden', 'ERR_BAD_REQUEST', config, undefined, {
			status: 403,
			statusText: 'Forbidden',
			headers: {},
			config,
			data: {},
		});
		const refusalAware = {
			queryKey: ['get_configuration', 'ins-1'],
			meta: { refusalIsAnAnswer: true },
		} as unknown as Parameters<
			typeof queryErrorHandler
		>[1];

		queryErrorHandler(forbidden, refusalAware);
		expect(toast.error).not.toHaveBeenCalled();
		queryErrorHandler(networkError, refusalAware);
		expect(toast.error).toHaveBeenCalledOnce();
	});

	it('leaves the failures a query reads as answers alone, and still toasts any other', () => {
		const answered = {
			queryKey: ['ins-1', 'get_secrets_public_key', 'clu-1'],
			meta: { isAnswer: (error: AxiosError) => [404, 409].includes(error.response?.status ?? 0) },
		} as unknown as Parameters<
			typeof queryErrorHandler
		>[1];
		const refused = (status: number) =>
			new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, undefined, { status } as AxiosResponse);

		queryErrorHandler(refused(404), answered);
		queryErrorHandler(refused(409), answered);
		expect(toast.error).not.toHaveBeenCalled();
		expect(console.error).not.toHaveBeenCalled();
		queryErrorHandler(refused(500), answered);
		expect(toast.error).toHaveBeenCalledOnce();
	});

	it('reports a failure a query shows itself to RUM, without a toast', () => {
		const ownsFailure = {
			queryKey: ['get_configuration', 'ins-1'],
			meta: { reportsOwnFailure: true },
		} as unknown as Parameters<
			typeof queryErrorHandler
		>[1];

		queryErrorHandler(networkError, ownsFailure);

		expect(toast.error).not.toHaveBeenCalled();
		expect(console.error).toHaveBeenCalledWith(networkError);
	});

	it('toasts a connectivity failure from an entity that is not restarting', () => {
		queryErrorHandler(networkError, queryFor(['ins-1', 'databases']));
		expect(toast.error).toHaveBeenCalled();
	});

	it('keeps a restarting entity’s connectivity failures out of toasts and out of RUM', () => {
		markRestarting(['ins-1'], { reach: 'down', ttlMs: 60_000 });
		queryErrorHandler(networkError, queryFor(['get_status', 'ins-1']));
		expect(toast.error).not.toHaveBeenCalled();
		// console.error is what the RUM SDK collects; the suppressed failure must not reach it.
		expect(console.error).not.toHaveBeenCalled();
		expect(console.debug).toHaveBeenCalled();
	});

	it('lets a read in flight when a restart settles finish, instead of cancelling and resending it', async () => {
		const release = markRestarting(['ins-9'], { reach: 'down', ttlMs: 60_000 });
		// A poll already holds data, which is when TanStack cancels an in-flight fetch to refetch.
		queryClient.setQueryData(['ins-9', 'status'], 'before');
		let calls = 0;
		let resolveFetch: (value: string) => void = () => {};
		const observer = new QueryObserver(queryClient, {
			queryKey: ['ins-9', 'status'],
			queryFn: () => {
				calls += 1;
				return new Promise<string>((resolve) => {
					resolveFetch = resolve;
				});
			},
		});
		const unsubscribe = observer.subscribe(() => {});

		release();
		// The settle listener's invalidation runs a tick after the release.
		await new Promise((resolve) => setTimeout(resolve, 10));
		resolveFetch('ok');
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(calls).toBe(1);
		unsubscribe();
		queryClient.removeQueries({ queryKey: ['ins-9'] });
	});

	it('leaves a failure a route load is awaiting to the route: no toast, nothing for RUM', () => {
		const query = queryFor(['org-1']);
		const release = claimForRoute(query, new AbortController().signal);

		queryErrorHandler(networkError, query);
		expect(toast.error).not.toHaveBeenCalled();
		expect(console.error).not.toHaveBeenCalled();

		release();
		queryErrorHandler(networkError, query);
		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(console.error).toHaveBeenCalledWith(networkError);
	});

	it('still toasts a real answer from a restarting entity', () => {
		markRestarting(['ins-1'], { reach: 'down', ttlMs: 60_000 });
		queryErrorHandler(
			Object.assign(new AxiosError('Forbidden'), { response: { status: 403, data: 'Forbidden' } }),
			queryFor(['ins-1', 'databases']),
		);
		expect(toast.error).toHaveBeenCalled();
	});
});

describe('a write that got no verdict', () => {
	const sent = (data: unknown, method = 'post') => ({ method, data }) as InternalAxiosRequestConfig;
	const gatewayTimeout = (config: InternalAxiosRequestConfig) =>
		new AxiosError('Request failed with status code 504', AxiosError.ERR_BAD_RESPONSE, config, undefined, {
			status: 504,
			statusText: '',
			data: { type: 'about:blank', code: 'GATEWAY_TIMEOUT', title: 'Proxied operation timed out after 30s' },
			headers: {},
			config,
		});
	const timedOut = (config: InternalAxiosRequestConfig) =>
		new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, config);

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('is described by its status, not by whatever the gateway sent', () => {
		expect(describeError(gatewayTimeout(sent({ operation: 'insert' })))).toEqual({
			title: OUTCOME_UNKNOWN_TITLE,
			description: UNANSWERED_WRITE_MESSAGE,
			message: UNANSWERED_WRITE_MESSAGE,
		});
	});

	it('counts an unanswered sealed operation as a write, whatever it sealed', () => {
		expect(describeError(gatewayTimeout(sent({ operation: 'encrypted_operation', envelope: 'enc:v1:x' }))))
			.toMatchObject({
				title: OUTCOME_UNKNOWN_TITLE,
			});
	});

	it('includes a sealed operation that ran but could not return its result', () => {
		const executed = new SealedOperationError('drop_user', {
			status: 500,
			body: { error: 'serialization failed' },
			executed: true,
		});
		expect(describeError(executed)).toMatchObject({
			title: OUTCOME_UNKNOWN_TITLE,
			description:
				'The cluster ran drop_user but could not return its result. Check whether it took effect before you try again.',
		});
		expect(shouldToastOwnFailure(executed)).toBe(false);
	});

	it('includes a sealed operation whose answer could not be read', () => {
		const unreadable = new UnreadableSealedAnswerError('drop_user', new Error('tag'));
		expect(describeError(unreadable)).toMatchObject({ title: OUTCOME_UNKNOWN_TITLE });
		expect(shouldToastOwnFailure(unreadable)).toBe(false);
	});

	it("treats a sealed write the node answered with a gateway's status as one that may have run, but not a read", () => {
		const write = new SealedOperationError('drop_user', { status: 503, body: { error: 'worker exited' } });
		expect(describeError(write)).toMatchObject({ title: OUTCOME_UNKNOWN_TITLE });
		const read = new SealedOperationError('list_users', { status: 503, body: { error: 'worker exited' } });
		expect(shouldToastOwnFailure(read)).toBe(true);
	});

	it('reads the text of a plaintext answer a sealed read got instead, in either body shape', () => {
		const config = sent({ operation: 'encrypted_operation' });
		const problem = new UnreadableSealedAnswerError('list_users', gatewayTimeout(config));
		expect(describeError(problem)).toMatchObject({
			title: 'GATEWAY_TIMEOUT',
			message: 'Proxied operation timed out after 30s',
		});
		const custody = new AxiosError(
			'Request failed with status code 503',
			AxiosError.ERR_BAD_RESPONSE,
			config,
			undefined,
			{
				status: 503,
				statusText: '',
				data: { error: 'secrets custody is not initialized on this node' },
				headers: {},
				config,
			},
		);
		expect(describeError(new UnreadableSealedAnswerError('list_users', custody)).message).toBe(
			'secrets custody is not initialized on this node',
		);
	});

	it('leaves a sealed read that may have run to the usual extraction', () => {
		const unreadable = new UnreadableSealedAnswerError('list_users', new Error('tag'));
		expect(describeError(unreadable)).toMatchObject({ description: unreadable.message });
		expect(shouldToastOwnFailure(unreadable)).toBe(true);
		const executed = new SealedOperationError('list_users', { status: 500, body: {}, executed: true });
		expect(shouldToastOwnFailure(executed)).toBe(true);
	});

	it("describes a sealed operation's own refusal by its text, as a plain failure", () => {
		const refused = new SealedOperationError('add_user', { status: 409, body: { error: 'User x already exists' } });
		expect(describeError(refused)).toMatchObject({ description: 'User x already exists' });
		expect(shouldToastOwnFailure(refused)).toBe(true);
	});

	it.each([
		['a problem document', { code: 'FORBIDDEN', title: 'Not authorized', detail: 'list_users needs super_user' }, {
			title: 'FORBIDDEN',
			description: 'Not authorized: list_users needs super_user',
		}],
		['a plain string', 'custody is not initialized', { description: 'custody is not initialized' }],
	])('keeps the text of a sealed refusal whose body is %s', (_, body, expected) => {
		expect(describeError(new SealedOperationError('list_users', { status: 403, body }))).toMatchObject(expected);
	});

	it('leaves a read with the same failure to the usual extraction', () => {
		expect(describeError(gatewayTimeout(sent({ operation: 'get_job' })))).toEqual({
			title: 'GATEWAY_TIMEOUT',
			description: 'Proxied operation timed out after 30s',
			message: 'Proxied operation timed out after 30s',
		});
	});

	it('gets a toast of its own, never collapsed with another write or with read timeouts', () => {
		errorHandler(timedOut(sent({ operation: 'delete', hash_values: [1] })));
		errorHandler(timedOut(sent({ operation: 'insert', records: [{ id: 2 }] })));
		errorHandler(timedOut(sent({ operation: 'describe_all' })));

		const toasts = vi.mocked(toast.error).mock.calls.map(([title, options]) => [title, options?.id]);
		expect(toasts).toEqual([
			[OUTCOME_UNKNOWN_TITLE, undefined],
			[OUTCOME_UNKNOWN_TITLE, undefined],
			['Error', 'request-timeout'],
		]);
	});

	it('tells a mutation’s caller not to add a "failed" toast of its own', () => {
		expect(shouldToastOwnFailure(timedOut(sent({ operation: 'restart' })))).toBe(false);
		expect(shouldToastOwnFailure(timedOut(sent({ operation: 'get_status' })))).toBe(true);
		expect(shouldToastOwnFailure(new Error('Secret "x" not found'))).toBe(true);
	});
});

describe('a write Harper answered without saying whether it landed', () => {
	const message = "Harper's answer didn't say it deleted that record, so it may or may not be gone.";

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('is described as an unknown outcome, in its own words and with what to do', () => {
		const described = describeError(new UnconfirmedWriteError(message));

		expect(described).toEqual({
			title: OUTCOME_UNKNOWN_TITLE,
			description: described.message,
			message: `${message} Check whether it took effect before you try again.`,
		});
	});

	it('tells a mutation’s caller not to add a "failed" toast of its own', () => {
		expect(shouldToastOwnFailure(new UnconfirmedWriteError(message))).toBe(false);
	});

	it('gets a toast of its own, never collapsed with read timeouts', () => {
		errorHandler(new UnconfirmedWriteError(message));
		errorHandler(new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED));

		const toasts = vi.mocked(toast.error).mock.calls.map(([title, options]) => [title, options?.id]);
		expect(toasts).toEqual([[OUTCOME_UNKNOWN_TITLE, undefined], ['Error', 'request-timeout']]);
	});

	it('leaves a plain failure from the same writes an ordinary failure', () => {
		const skipped = new Error('Harper skipped it: nothing is stored under that key any more.');

		expect(describeError(skipped).title).not.toBe(OUTCOME_UNKNOWN_TITLE);
		expect(shouldToastOwnFailure(skipped)).toBe(true);
	});

	it('is still an unknown outcome when reading the records back settled nothing', () => {
		const inconclusive = new ReadBackInconclusiveError(
			"Harper didn't confirm the delete, and 1 of 3 records are still stored.",
		);

		expect(describeError(inconclusive)).toMatchObject({
			title: OUTCOME_UNKNOWN_TITLE,
			message: `${inconclusive.message} Check whether it took effect before you try again.`,
		});
		expect(shouldToastOwnFailure(inconclusive)).toBe(false);
	});

	it('reads as a plain failure, under its own title, once the stored records show nothing landed', () => {
		const notApplied = new WriteNotAppliedError(
			"The record wasn't updated",
			"Harper didn't confirm the save, and the stored record doesn't have your change.",
			{ cause: new UnconfirmedWriteError(message) },
		);

		expect(describeError(notApplied)).toEqual({
			title: "The record wasn't updated",
			description: notApplied.message,
			message: notApplied.message,
		});
	});
});

describe('a restart Harper accepted whose target was never confirmed back', () => {
	const unconfirmed = () =>
		new RestartUnconfirmedError(
			new AxiosError('timeout of 3000ms exceeded', AxiosError.ECONNABORTED, {
				method: 'post',
				data: { operation: 'user_info' },
			} as InternalAxiosRequestConfig),
		);

	it('is described as not back yet, never by the probe’s own failure', () => {
		expect(describeError(unconfirmed())).toEqual({
			title: RESTART_UNCONFIRMED_TITLE,
			description: RESTART_UNCONFIRMED_MESSAGE,
			message: RESTART_UNCONFIRMED_MESSAGE,
		});
	});

	it('tells a mutation’s caller not to add a "failed" toast of its own', () => {
		expect(shouldToastOwnFailure(unconfirmed())).toBe(false);
	});
});

describe('a load job Studio stopped following before it ended', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const pollFailure = () => {
		const config = { method: 'post', data: JSON.stringify({ operation: 'get_job', id: 'job-7' }) };
		return new AxiosError(
			'Request failed with status code 502',
			AxiosError.ERR_BAD_RESPONSE,
			config as InternalAxiosRequestConfig,
			undefined,
			{
				status: 502,
				statusText: '',
				data: '<html>upstream secret-host-01 is down</html>',
				headers: {},
				config: config as InternalAxiosRequestConfig,
			},
		);
	};

	const anyNode = "If your role can list jobs, also look for job job-7 on the Status page's Jobs tab.";
	it.each(
		[
			['polling-failed', "Studio could no longer read this import's job", anyNode],
			[
				'not-found',
				"Studio couldn't find this import's job on the node it reached",
				"If your role can list jobs, look for job job-7 on the Jobs tab of each instance's Status page: "
				+ 'only the node that ran it lists it.',
			],
			['deadline', 'Studio stopped following this import before it could confirm how it ended', anyNode],
		] as const,
	)('is described as an unknown outcome when %s, naming the job and where to check', (reason, why, where) => {
		const described = describeError(new ImportJobUnconfirmedError('job-7', reason, pollFailure()));

		expect(described.title).toBe(OUTCOME_UNKNOWN_TITLE);
		expect(described.description).toBe(described.message);
		expect(described.message).toContain(why);
		expect(described.message).toContain('It may still be running, or it may have finished.');
		expect(described.message).toContain('Check the table before you import this data again');
		expect(described.message).toContain(where);
		expect(described.message).not.toMatch(/try again|retry|fail/i);
		expect(described.message).not.toContain('secret-host-01');
		expect(described.message).not.toContain('502');
	});

	it('tells a mutation’s caller not to add a "failed" toast of its own', () => {
		expect(shouldToastOwnFailure(new ImportJobUnconfirmedError('job-7', 'deadline'))).toBe(false);
		expect(shouldToastOwnFailure(new ImportJobUnconfirmedError('job-7', 'polling-failed', pollFailure()))).toBe(
			false,
		);
	});

	it('gets a toast of its own, never collapsed with read timeouts, whatever it carries', () => {
		const timeout = new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED);
		errorHandler(
			Object.assign(new ImportJobUnconfirmedError('job-7', 'polling-failed', timeout), { code: timeout.code }),
		);
		errorHandler(timeout);

		const toasts = vi.mocked(toast.error).mock.calls.map(([title, options]) => [title, options?.id]);
		expect(toasts).toEqual([[OUTCOME_UNKNOWN_TITLE, undefined], ['Error', 'request-timeout']]);
	});

	it('leaves a job Harper finished with ERROR an ordinary failure', () => {
		const failed = new ImportJobError('Value "x" in property age must be a number');

		expect(describeError(failed).title).not.toBe(OUTCOME_UNKNOWN_TITLE);
		expect(describeError(failed).message).toBe('Value "x" in property age must be a number');
		expect(shouldToastOwnFailure(failed)).toBe(true);
	});

	it('leaves the poll failure itself to the usual extraction, as a read', () => {
		expect(describeError(pollFailure()).title).not.toBe(OUTCOME_UNKNOWN_TITLE);
	});
});

describe('a cluster a durable workflow holds', () => {
	const config = { url: '/Cluster/clu-1', method: 'put' } as InternalAxiosRequestConfig;
	const held = new AxiosError('Request failed with status code 409', AxiosError.ERR_BAD_REQUEST, config, undefined, {
		status: 409,
		statusText: '',
		data: { code: 'Conflict', title: 'Cluster is held by workflow wf-abc; wait for it to finish before the update' },
		headers: {},
		config,
	});

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.restoreAllMocks();
		queryClient.clear();
	});

	it('is described in our words, without the workflow id', () => {
		const described = describeError(held);
		expect(described.title).toBe('Update in progress');
		expect(described.message).toMatch(/busy with an update/);
		expect(JSON.stringify(described)).not.toContain('wf-abc');
	});

	it('refetches that cluster’s record and nothing else, even for a mutation that renders its own failure', async () => {
		queryClient.setQueryData(['clu-1'], { id: 'clu-1' });
		queryClient.setQueryData(['clu-1', 'databases'], {});
		queryClient.setQueryData(['clu-2'], { id: 'clu-2' });
		const observer = new MutationObserver(queryClient, {
			mutationFn: () => Promise.reject(held),
			meta: { skipGlobalErrorToast: true },
		});
		await expect(observer.mutate()).rejects.toBe(held);
		expect(toast.error).not.toHaveBeenCalled();
		expect(queryClient.getQueryState(['clu-1'])?.isInvalidated).toBe(true);
		expect(queryClient.getQueryState(['clu-1', 'databases'])?.isInvalidated).toBe(false);
		expect(queryClient.getQueryState(['clu-2'])?.isInvalidated).toBe(false);
	});

	it('refetches nothing for an unrelated failure', async () => {
		const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
		const observer = new MutationObserver(queryClient, { mutationFn: () => Promise.reject(new Error('nope')) });
		await expect(observer.mutate()).rejects.toThrow('nope');
		expect(invalidate).not.toHaveBeenCalled();
	});
});

describe('an optional read', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('fails quietly when it says so: no toast, nothing for RUM', () => {
		vi.clearAllMocks();
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		queryErrorHandler(new Error('boom'), { queryKey: ['x'], meta: { quietErrors: true } } as never);
		expect(toast.error).not.toHaveBeenCalled();
		expect(errorSpy).not.toHaveBeenCalled();
	});
});
