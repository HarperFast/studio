import type { InstanceTypeConfig } from '@/config/instanceClientConfig';
import {
	isUnknownWriteOutcome,
	ReadBackInconclusiveError,
	UnconfirmedWriteError,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';
import type { AxiosInstance } from 'axios';
import { searchById } from './getSearchById';
import type { RecordEncoding } from './recordEncoding';

/**
 * What the stored records, read back after a write whose outcome is unknown, say about that write. `sameNode`: the
 * read reached the node that answered the write. A cluster's own address can send it to a node replication hasn't
 * caught up on yet.
 */
export type ReadBackVerdict =
	| { kind: 'applied' }
	| { kind: 'notApplied'; sameNode?: boolean }
	| { kind: 'inconclusive'; message?: string };

/** A rejection means the read itself failed. */
export type ReadBack = () => Promise<ReadBackVerdict>;

export interface ReadBackOption {
	/** Omitted when the written keys can't be looked up, and then the unknown outcome stands. */
	readBack?: ReadBack;
}

export interface ReadBackTarget extends InstanceTypeConfig {
	instanceClient: AxiosInstance;
	databaseName: string;
	tableName: string;
	encoding: RecordEncoding;
	/** Undefined for a dynamic table, which declares no types. */
	primaryKeyType: string | undefined;
}

interface NotAppliedCopy {
	title: string;
	message: string;
}

export const RECORD_EDIT_NOT_APPLIED: NotAppliedCopy = {
	title: "The record wasn't updated",
	message:
		"Harper didn't confirm the save, and the stored record doesn't have your change. Your edit is still in the editor, so you can save it again.",
};

/** Resolved in place of Harper's answer: the answer never confirmed the write, but the stored records do. */
export const CONFIRMED_BY_READ_BACK = Symbol('confirmedByReadBack');

type ReadBackSettled<T> = T | typeof CONFIRMED_BY_READ_BACK;

/** A short read with no gateway retry, so a write that already waited out its own timeout doesn't double the wait. */
export const READ_BACK_TIMEOUT_MS = 15_000;

const INCONCLUSIVE_READ_BACK_MESSAGE =
	"Harper didn't confirm the change, and the stored records match neither the change nor what was there before.";

const NOT_YET_APPLIED_MESSAGE =
	"Harper didn't confirm the change, and the stored records don't show it yet. It may still land, or replicate from another node.";

/**
 * Declared key types `search_by_id` finds by the string or number Studio holds. The grid reads rows as JSON, so a
 * Date or binary key arrives as a string that finds nothing, and a delete would read as applied.
 */
const LOOKUP_KEY_TYPES: ReadonlySet<string | undefined> = new Set([
	undefined,
	'id',
	'string',
	'int',
	'long',
	'float',
	'any',
]);

/**
 * `search_by_id` takes only string and number keys. A number the grid may have rounded could name another record,
 * and the read-back would judge that one.
 */
function lookupKeys(keys: readonly unknown[]): boolean {
	return keys.length > 0
		&& keys.every((key) =>
			typeof key === 'string' || (typeof key === 'number' && Math.abs(key) <= Number.MAX_SAFE_INTEGER)
		);
}

export function readBackByKeys(
	target: ReadBackTarget,
	keys: unknown[],
	judge: (answer: unknown) => ReadBackVerdict,
): ReadBack | undefined {
	if (!LOOKUP_KEY_TYPES.has(target.primaryKeyType?.toLowerCase()) || !lookupKeys(keys)) {
		return undefined;
	}
	const { instanceClient, databaseName, tableName, encoding, entityType } = target;
	return async () => {
		const { data } = await searchById(
			instanceClient,
			{ databaseName, tableName, ids: keys, encoding },
			{ timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true },
		);
		const verdict = judge(data);
		return verdict.kind === 'notApplied' ? { kind: 'notApplied', sameNode: entityType === 'instance' } : verdict;
	};
}

export function describeConfirmedByReadBack(count: number): string {
	return `Harper didn't confirm this, so Studio read the stored ${count === 1 ? 'record' : 'records'} back to check.`;
}

const failedReadBacks = new WeakSet<object>();

/** Don't refetch after one: Harper just failed a read, and the refetch's error toasts would bury the write's. */
export function readBackFailed(error: unknown): boolean {
	return typeof error === 'object' && error !== null && failedReadBacks.has(error);
}

export function refreshesTableAfter(error: unknown): boolean {
	return error instanceof WriteNotAppliedError || (isUnknownWriteOutcome(error) && !readBackFailed(error));
}

/**
 * Only when the read-back found the record changed: an editor resets its draft on a refetched record that isn't the
 * same object, and one holding a Date, Map or binary value never is.
 */
export function refreshesOpenRecordAfter(error: unknown): boolean {
	return error instanceof ReadBackInconclusiveError && !error.storedUnchanged;
}

/**
 * Unchanged records mean the write didn't apply only after an answer Studio couldn't read, and only when the read
 * reached the node that answered: Harper answers a write once it has finished it. Otherwise the write may still land
 * or replicate. Runs inside the mutation so the verdict reaches the global error toast after the caller unmounts.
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
			if (error instanceof UnconfirmedWriteError && verdict.sameNode) {
				throw new WriteNotAppliedError(notApplied.title, notApplied.message, { cause: error });
			}
			throw new ReadBackInconclusiveError(NOT_YET_APPLIED_MESSAGE, { cause: error, storedUnchanged: true });
		}
		throw new ReadBackInconclusiveError(verdict.message ?? INCONCLUSIVE_READ_BACK_MESSAGE, { cause: error });
	}
}
