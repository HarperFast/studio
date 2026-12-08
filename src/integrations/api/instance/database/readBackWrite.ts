import {
	isUnknownWriteOutcome,
	ReadBackInconclusiveError,
	UnconfirmedWriteError,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';

/** What the stored records, read back after a write whose outcome is unknown, say about that write. */
export type ReadBackVerdict =
	| { kind: 'applied' }
	| { kind: 'notApplied' }
	| { kind: 'inconclusive'; message?: string };

/** Reads the written records back and judges them. A rejection means the read itself failed. */
export type ReadBack = () => Promise<ReadBackVerdict>;

export interface ReadBackOption {
	/**
	 * Called only when the write's outcome is unknown. Omitted when nothing could identify the records (a record
	 * with no primary key), and then the unknown outcome stands.
	 */
	readBack?: ReadBack;
}

interface NotAppliedCopy {
	title: string;
	message: string;
}

/** For the record editor, whose save goes through `update` or `put` and leaves the draft open when it fails. */
export const RECORD_EDIT_NOT_APPLIED: NotAppliedCopy = {
	title: "The record wasn't updated",
	message:
		"Harper didn't confirm the save, and the stored record doesn't have your change. Your edit is still in the editor, so you can save it again.",
};

/** Resolved in place of Harper's answer: the answer never confirmed the write, but the stored records do. */
export const CONFIRMED_BY_READ_BACK = Symbol('confirmedByReadBack');

type ReadBackSettled<T> = T | typeof CONFIRMED_BY_READ_BACK;

/** A short read, so a write that already waited out its own timeout doesn't double the wait. */
export const READ_BACK_TIMEOUT_MS = 15_000;

const INCONCLUSIVE_READ_BACK_MESSAGE =
	"Harper didn't confirm the change, and the stored records match neither the change nor what was there before.";

const NOT_YET_APPLIED_MESSAGE =
	"Harper didn't answer, and the stored records don't show the change yet. It may still land, or replicate from another node.";

/**
 * `search_by_id` takes only string and number keys. A number the grid may have rounded could name another record,
 * and the read-back would judge that one.
 */
export function readBackableKeys(keys: readonly unknown[]): boolean {
	return keys.length > 0
		&& keys.every((key) =>
			typeof key === 'string' || (typeof key === 'number' && Math.abs(key) <= Number.MAX_SAFE_INTEGER)
		);
}

export function describeConfirmedByReadBack(count: number): string {
	return `Harper didn't confirm this, so Studio read the stored ${count === 1 ? 'record' : 'records'} back to check.`;
}

const failedReadBacks = new WeakSet<object>();

/**
 * Whether this write error is one whose read-back was tried and failed. Harper didn't answer a read moments ago, so
 * a caller shouldn't refetch to let the user check: the refetch would fail too, and its error toasts would bury the
 * one saying the outcome is unknown.
 */
export function readBackFailed(error: unknown): boolean {
	return typeof error === 'object' && error !== null && failedReadBacks.has(error);
}

/** After a failed write: refetch the table so the user has current rows to check before trying again. */
export function refreshesTableAfter(error: unknown): boolean {
	return error instanceof WriteNotAppliedError || (isUnknownWriteOutcome(error) && !readBackFailed(error));
}

/**
 * After a failed write: refetch the open record too. Only when the read-back found it changed. An editor resets its
 * draft when a refetched record isn't the same object, and a record holding a Date, Map or binary value never is.
 */
export function refreshesOpenRecordAfter(error: unknown): boolean {
	return error instanceof ReadBackInconclusiveError && !error.storedUnchanged;
}

/**
 * Runs a write, and when its outcome is unknown (no answer, or one that couldn't be read), reads the records back
 * to settle it.
 *
 * - The records show the write: resolves {@link CONFIRMED_BY_READ_BACK}, so the caller reports success.
 * - They show nothing changed, after an answer Studio couldn't read: rejects with a {@link WriteNotAppliedError}, whose
 *   copy can say to try again. Harper answers a write only once it has applied it or not.
 * - They show nothing changed, after no answer: a timed-out or gateway-failed write may still be running, or have
 *   landed on a node the read didn't reach, so this rejects with a {@link ReadBackInconclusiveError} marked
 *   `storedUnchanged`.
 * - Anything else: rejects with a {@link ReadBackInconclusiveError}, still an unknown outcome.
 * - The read itself fails, or there is no `readBack`: rejects with the write's own error, which
 *   {@link readBackFailed} then tells apart.
 *
 * Done inside the mutation rather than by its caller, so the save stays pending until it is settled and the answer
 * still reaches the global error toast if the caller unmounted meanwhile.
 */
export async function settleByReadBack<T>(
	write: () => Promise<T>,
	readBack: ReadBack | undefined,
	notApplied: NotAppliedCopy,
): Promise<ReadBackSettled<T>> {
	try {
		return await write();
	} catch (error) {
		if (!readBack || !isUnknownWriteOutcome(error)) {
			throw error;
		}
		let verdict: ReadBackVerdict;
		try {
			verdict = await readBack();
		} catch {
			// Nothing more is known than before, and the write's own error says what that is.
			if (typeof error === 'object' && error !== null) {
				failedReadBacks.add(error);
			}
			throw error;
		}
		if (verdict.kind === 'applied') {
			return CONFIRMED_BY_READ_BACK;
		}
		if (verdict.kind === 'notApplied') {
			if (error instanceof UnconfirmedWriteError) {
				throw new WriteNotAppliedError(notApplied.title, notApplied.message, { cause: error });
			}
			throw new ReadBackInconclusiveError(NOT_YET_APPLIED_MESSAGE, { cause: error, storedUnchanged: true });
		}
		throw new ReadBackInconclusiveError(verdict.message ?? INCONCLUSIVE_READ_BACK_MESSAGE, { cause: error });
	}
}
