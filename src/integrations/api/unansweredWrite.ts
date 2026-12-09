import { isReadRequest } from '@/integrations/api/isReadOperation';
import { pluralize } from '@/lib/pluralize';
import { AxiosError, isAxiosError } from 'axios';

export const OUTCOME_UNKNOWN_TITLE = 'Outcome unknown';

export const UNANSWERED_WRITE_MESSAGE = "The server couldn't confirm whether that went through. "
	+ 'Check whether it took effect before you try again, or it may happen twice.';

export function describeUnansweredWrites(count: number): string {
	const they = count === 1 ? 'it' : 'they';
	return `${pluralize(count, 'request', 'requests')} couldn't be confirmed, so ${they} may have gone through. `
		+ `Check before you try again, or ${they} may run twice.`;
}

// Axios reports a request that got no response as ERR_NETWORK, a CORS rejection and a connection
// dropped after the request went out alike, so none of them says the server was never reached.
// ECONNABORTED/ETIMEDOUT are the timeout pair; which one axios uses depends on
// `transitional.clarifyTimeoutError`.
export const NO_RESPONSE_CODES: ReadonlySet<string> = new Set([
	AxiosError.ERR_NETWORK,
	AxiosError.ETIMEDOUT,
	AxiosError.ECONNABORTED,
]);

// A proxy answers these for an upstream that may already have the request (central manager's
// operations proxy sends 504 after forwarding it), and Harper answers 503 when the worker it handed an
// operation to exits or overruns. The same reasoning stops the gateway retry from replaying a write.
export const NO_VERDICT_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * A write Harper answered without saying whether it landed. It may have, so it must not read as a plain
 * failure that invites a retry.
 */
export class UnconfirmedWriteError extends Error {}

/**
 * An unknown outcome that reading the records back didn't settle. Harper did answer that read, so a refetch is
 * unlikely to fail. `storedUnchanged`: the stored records are still what was there before, though the write may yet
 * land, so a refetch of them would show nothing new.
 */
export class ReadBackInconclusiveError extends UnconfirmedWriteError {
	readonly storedUnchanged: boolean;

	constructor(message: string, options?: ErrorOptions & { storedUnchanged?: boolean }) {
		super(message, options);
		this.storedUnchanged = options?.storedUnchanged ?? false;
	}
}

/**
 * An unknown outcome that reading the records back settled: none of the write is in the stored records. Not an
 * unknown outcome any more, so it reads as an ordinary failure with its own title.
 */
export class WriteNotAppliedError extends Error {
	readonly title: string;

	constructor(title: string, message: string, options?: ErrorOptions) {
		super(message, options);
		this.title = title;
	}
}

export function isUnknownWriteOutcome(rawErr: unknown): boolean {
	return rawErr instanceof UnconfirmedWriteError || isUnansweredWrite(rawErr);
}

/** Its failure must not read as a plain failure: it may have been applied, so a retry can apply it twice. */
export function isUnansweredWrite(rawErr: unknown): rawErr is AxiosError {
	if (!isAxiosError(rawErr) || !rawErr.config) {
		return false;
	}
	const status = rawErr.response?.status;
	const noVerdict = typeof status === 'number'
		? NO_VERDICT_STATUSES.has(status)
		: typeof rawErr.code === 'string' && NO_RESPONSE_CODES.has(rawErr.code);
	// Last: it may parse a serialized body, and only these failures need it.
	return noVerdict && !isReadRequest(rawErr.config);
}
