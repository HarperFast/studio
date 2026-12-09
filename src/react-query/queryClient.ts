import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import {
	CLUSTER_BUSY_MESSAGE,
	CLUSTER_BUSY_TITLE,
	clusterHeldByWorkflow,
} from '@/integrations/api/cluster/clusterHeldByWorkflow';
import { BackupJobUnreportedError } from '@/integrations/api/instance/backups/backups';
import { describeImportJobUnconfirmed, ImportJobUnconfirmedError } from '@/integrations/api/instance/database/getJob';
import { SealedOperationError, UnreadableSealedAnswerError } from '@/integrations/api/instance/sealedOperation';
import {
	RESTART_UNCONFIRMED_MESSAGE,
	RESTART_UNCONFIRMED_TITLE,
	RestartUnconfirmedError,
} from '@/integrations/api/instance/status/restartUnconfirmed';
import { isReadOperation } from '@/integrations/api/isReadOperation';
import {
	isUnansweredWrite,
	NO_VERDICT_STATUSES,
	OUTCOME_UNKNOWN_TITLE,
	UNANSWERED_WRITE_MESSAGE,
	UnconfirmedWriteError,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';
import { errorText } from '@/lib/errorText';
import { isRestartNoise } from '@/lib/restart/restartGate';
import { onRestartSettled } from '@/lib/restart/restartTracker';
import { invalidateEntityQueries } from '@/react-query/invalidateEntityQueries';
import { isClaimedByRoute } from '@/react-query/routeQueryClaims';
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { toast } from 'sonner';

interface DescribedError {
	title: string;
	description: string;
	message: string;
}

/** An {@link UnconfirmedWriteError}'s message says which write may have happened; this says what to do. */
const UNCONFIRMED_WRITE_ADVICE = 'Check whether it took effect before you try again.';

function describeUnknownOutcome(rawErr: unknown): DescribedError | undefined {
	const copy = (title: string, message: string) => ({ title, description: message, message });
	if (isUnansweredWrite(rawErr)) {
		return copy(OUTCOME_UNKNOWN_TITLE, UNANSWERED_WRITE_MESSAGE);
	}
	if (rawErr instanceof RestartUnconfirmedError) {
		return copy(RESTART_UNCONFIRMED_TITLE, RESTART_UNCONFIRMED_MESSAGE);
	}
	if (rawErr instanceof ImportJobUnconfirmedError) {
		return copy(OUTCOME_UNKNOWN_TITLE, describeImportJobUnconfirmed(rawErr));
	}
	if (rawErr instanceof UnconfirmedWriteError) {
		return copy(OUTCOME_UNKNOWN_TITLE, `${rawErr.message} ${UNCONFIRMED_WRITE_ADVICE}`);
	}
	if (rawErr instanceof BackupJobUnreportedError) {
		return copy(OUTCOME_UNKNOWN_TITLE, rawErr.message);
	}
	// A sealed read that may have run is only a failed read; a sealed write that may have run is an unknown outcome.
	if (rawErr instanceof SealedOperationError && !isReadOperation(rawErr.operation)) {
		if (rawErr.executed) {
			return copy(
				OUTCOME_UNKNOWN_TITLE,
				`The cluster ran ${rawErr.operation} but could not return its result. ${UNCONFIRMED_WRITE_ADVICE}`,
			);
		}
		// Harper answers these when the worker it handed the operation to exits or overruns, so it may have run.
		if (NO_VERDICT_STATUSES.has(rawErr.status)) {
			return copy(
				OUTCOME_UNKNOWN_TITLE,
				`The cluster answered ${rawErr.operation} with ${rawErr.status}, so it may have run. ${UNCONFIRMED_WRITE_ADVICE}`,
			);
		}
	}
	if (rawErr instanceof UnreadableSealedAnswerError && !isReadOperation(rawErr.operation)) {
		return copy(OUTCOME_UNKNOWN_TITLE, `${rawErr.message} ${UNCONFIRMED_WRITE_ADVICE}`);
	}
	return undefined;
}

/**
 * Turn an error of unknown shape into display text, in both the shapes the UI needs.
 *
 * `title` + `description` are the toast's heading and body. `message` is the same text as one
 * sentence, for somewhere that has no heading — a form rendering the failure inline beside its
 * inputs. They differ only for a legacy `"Conflict: user already exists"` body, where the split
 * below moves the first clause into `title`: a single line built from `description` alone would
 * lose it. Everything comes from this one extractor so the inline text and the toast can't drift.
 */
export function describeError(rawErr: unknown): DescribedError {
	const unknownOutcome = describeUnknownOutcome(rawErr);
	if (unknownOutcome) {
		return unknownOutcome;
	}
	if (rawErr instanceof WriteNotAppliedError) {
		return { title: rawErr.title, description: rawErr.message, message: rawErr.message };
	}
	// The raw refusal names an internal workflow id; customers see it too, so it gets our own copy.
	if (clusterHeldByWorkflow(rawErr)) {
		return { title: CLUSTER_BUSY_TITLE, description: CLUSTER_BUSY_MESSAGE, message: CLUSTER_BUSY_MESSAGE };
	}
	let errorTitle = 'Error';
	let errorMsg = 'We had some trouble!';
	let splitTitleFromMsg = true;
	const axiosWrappedErr = rawErr as AxiosError<
		string | { error?: unknown; message?: unknown; code?: unknown; title?: unknown; detail?: unknown }
	>;
	const otherErr = rawErr as { message?: unknown };
	if (typeof rawErr === 'string') {
		errorMsg = rawErr;
	} else if (axiosWrappedErr?.response?.data) {
		const data = axiosWrappedErr.response.data;
		if (typeof data === 'string') {
			errorMsg = data;
		} else if (typeof data.title === 'string' && data.title) {
			// Harper 5 REST errors are RFC 9457 Problem Details: the "Code: message" string
			// became { code, title, detail? }. Map code → toast title and title (+ detail) →
			// description. The title is a plain sentence that may itself contain colons
			// ("Plan not found: plan-123"), so skip the "Title: detail" split below.
			// A 402's code is the server's error class ("ClientError"), and every 402 central manager
			// sends is about payment, so the status names it better.
			if (axiosWrappedErr.response.status === 402) {
				errorTitle = 'Payment required';
			} else if (typeof data.code === 'string' && data.code) {
				errorTitle = data.code;
			}
			const detail = errorText(data.detail);
			errorMsg = detail ? `${data.title}: ${detail}` : data.title;
			splitTitleFromMsg = false;
		} else {
			// `error`/`message` can be a structured object (e.g. Harper's deploy failures) —
			// extract its nested message (or JSON) rather than showing "[object Object]" (#1426).
			errorMsg = errorText(data.error) ?? errorText(data.message) ?? errorMsg;
		}
	} else {
		errorMsg = errorText(otherErr?.message) ?? errorMsg;
	}
	// Captured before the split below, which is a toast-only presentation choice: it moves the
	// first clause of the text into the heading, so only the pre-split value is a whole sentence.
	const message = errorMsg;
	// The JSON fallback from errorText produces messages full of colons that are not
	// "Title: detail" shaped — don't split those.
	if (splitTitleFromMsg && errorMsg.includes(':') && !errorMsg.startsWith('{') && !errorMsg.startsWith('[')) {
		const split = errorMsg.split(':');
		errorTitle = split.shift()!;
		errorMsg = split.join(':');
	}
	return { title: errorTitle, description: errorMsg, message };
}

/**
 * For a mutation's caller that toasts its own failure on top of the global toast: whether it should.
 * Not for a failure whose outcome is not known, whose global toast already says what is known — a
 * second one saying "failed" would contradict it and invite the retry it warns against.
 */
export function shouldToastOwnFailure(rawErr: unknown): boolean {
	return describeUnknownOutcome(rawErr) === undefined;
}

export function errorHandler(rawErr: unknown) {
	console.error(rawErr);
	const { title: errorTitle, description: errorMsg } = describeError(rawErr);
	const axiosWrappedErr = rawErr as AxiosError;
	// Axios surfaces request timeouts as ECONNABORTED / ETIMEDOUT. Multiple
	// queries can timeout in parallel and stack up identical toasts; collapse
	// them onto a single id so the user sees one instead of a wall.
	const isTimeout = axiosWrappedErr?.code === 'ECONNABORTED' || axiosWrappedErr?.code === 'ETIMEDOUT';
	// Same collapse for 403s. `pollUnlessForbidden` stops polls that 403, but other
	// repeat sources remain (route preloads and background queries firing while
	// signed out, #1546), and a permission failure repeated N times is still one
	// thing for the user to know.
	const isForbidden = axiosWrappedErr?.response?.status === 403;
	// Never collapsed: each warns about a different write, and a read timing out alongside one must
	// not replace it through `request-timeout`.
	const collapseId = describeUnknownOutcome(rawErr)
		? undefined
		: isTimeout
		? 'request-timeout'
		: isForbidden
		? 'request-forbidden'
		: undefined;
	toast.error(errorTitle, {
		id: collapseId,
		description: errorMsg,
		action: {
			label: 'Dismiss',
			onClick: () => toast.dismiss(),
		},
	});
}

/**
 * Every mutation error routes through the shared toast by default. A mutation can opt out
 * — to render its own inline UI or redirect instead — with `meta: { skipGlobalErrorToast: true }`
 * (e.g. the cloud login flow redirects an unverified user to the email-verification page, and
 * sign-up renders the failure in the form, above the submit button, instead of a toast that
 * fades away from the inputs).
 *
 * Exported so a test can build a throwaway `QueryClient` that routes errors the way the app
 * does without restating the opt-out rule — a copy of it in a test would keep passing after
 * this changed.
 */
export const mutationErrorHandler: NonNullable<MutationCache['config']['onError']> = (
	error,
	_variables,
	_onMutateResult,
	mutation,
	context,
) => {
	// Before the opt-out: forms that render their own failure still need the cluster record refetched, which is what
	// puts its workflow notice on the page that was refused. Only the record: the refused write changed nothing else.
	const held = clusterHeldByWorkflow(error);
	if (held?.clusterId) {
		void context.client.invalidateQueries({
			queryKey: getClusterInfoQueryOptions(held.clusterId).queryKey,
			exact: true,
		});
	}
	if (mutation.meta?.skipGlobalErrorToast) {
		return;
	}
	errorHandler(error);
};

/**
 * A connectivity failure from an entity Studio knows is restarting is expected, not news: requests
 * already in flight when it went down, and those to a cluster restarting one member at a time, still
 * fail even though new ones are held (`installRestartGate`). `console.debug`, not `console.error`:
 * the RUM SDK reports the latter.
 *
 * A failure a route load is awaiting is the route's: its error page is the message and its error
 * boundary the RUM report (`ensureRouteQueryData`).
 *
 * A query with `meta: { refusalIsAnAnswer: true }` handles a 403 itself, by showing it or by hiding what it would have shown, so it isn't toasted.
 * One with `meta: { reportsOwnFailure: true }` shows every failure itself, so RUM gets it and no toast repeats it.
 * One with `meta: { isAnswer: (error) => boolean }` reads the failures it accepts as states its page shows, so they aren't toasted or reported.
 */
export const queryErrorHandler: NonNullable<QueryCache['config']['onError']> = (error, query) => {
	if (isRestartNoise(error, query.queryKey)) {
		console.debug('Suppressed a failure from a restarting entity', error);
		return;
	}
	if (query.meta?.refusalIsAnAnswer && error instanceof AxiosError && error.response?.status === 403) {
		return;
	}
	if (typeof query.meta?.isAnswer === 'function' && query.meta.isAnswer(error)) {
		return;
	}
	if (query.meta?.reportsOwnFailure) {
		console.error(error);
		return;
	}
	if (isClaimedByRoute(query)) {
		return;
	}
	if (query.meta?.quietErrors) {
		console.debug('Suppressed a failure from an optional read', error);
		return;
	}
	if (query.meta?.inlineSearchError && query.getObserversCount() === 0) {
		console.error(error);
		return;
	}
	errorHandler(error);
};

export const queryClient = new QueryClient({
	queryCache: new QueryCache({
		onError: queryErrorHandler,
	}),
	mutationCache: new MutationCache({ onError: mutationErrorHandler }),
});

// Without `cancelRefetch: false`, every read the restart held — released a tick earlier — would be
// cancelled and sent again, doubling the burst a just-recovered instance receives.
onRestartSettled((entityId) =>
	void invalidateEntityQueries(queryClient, entityId, undefined, { cancelRefetch: false })
);
