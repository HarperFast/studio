import type { InstanceTypeConfig } from '@/config/instanceClientConfig';
import { connectionGenerationOf } from '@/integrations/api/connectionGeneration';
import {
	isUnknownWriteOutcome,
	ReadBackInconclusiveError,
	UnconfirmedWriteError,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';
import type { AxiosInstance } from 'axios';
import { searchByBigIntKey, searchById } from './getSearchById';
import type { RecordEncoding } from './recordEncoding';

/**
 * What the stored records, read back after a write whose outcome is unknown, say about that write. `sameNode`: the
 * read reached the node that answered the write. A cluster's own address can send it to a node replication hasn't
 * caught up on yet.
 */
export type ReadBackVerdict =
	| { kind: 'applied' }
	| { kind: 'notApplied'; sameNode?: boolean }
	| { kind: 'inconclusive'; message?: string; storedUnchanged?: boolean };

export interface ReadBack {
	read: () => Promise<ReadBackVerdict>;
	connectionGeneration: () => number | undefined;
}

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
	/** Searched by to read a BigInt key back, which `search_by_id` refuses. */
	primaryKey?: string;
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
 * Key types `search_by_id` finds by the string or number Studio holds. A grid page read as JSON holds a Date or
 * binary key (`Any` allows them) as a string that finds nothing, and a delete would read as applied. A dynamic
 * table refuses those keys.
 */
const LOOKUP_KEY_TYPES: ReadonlySet<string | undefined> = new Set([
	undefined,
	'id',
	'string',
	'int',
	'long',
	'float',
]);

/** Key types that can hold a BigInt. Harper refuses one in an ID or String key, so that write was answered. */
const BIGINT_KEY_TYPES: ReadonlySet<string | undefined> = new Set([undefined, 'bigint', 'any']);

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

function readStored(target: ReadBackTarget, keys: unknown[]): (() => Promise<unknown>) | undefined {
	const { instanceClient, databaseName, tableName, encoding, primaryKey } = target;
	const options = { timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true };
	const [key] = keys;
	if (keys.length === 1 && typeof key === 'bigint') {
		return encoding === 'cbor' && primaryKey && BIGINT_KEY_TYPES.has(target.primaryKeyType?.toLowerCase())
			? async () =>
				(await searchByBigIntKey(instanceClient, { databaseName, tableName, primaryKey, key }, options)).data
			: undefined;
	}
	if (!LOOKUP_KEY_TYPES.has(target.primaryKeyType?.toLowerCase()) || !lookupKeys(keys)) {
		return undefined;
	}
	return async () => (await searchById(instanceClient, { databaseName, tableName, ids: keys, encoding }, options)).data;
}

export function readBackByKeys(
	target: ReadBackTarget,
	keys: unknown[],
	judge: (answer: unknown) => ReadBackVerdict,
): ReadBack | undefined {
	const read = readStored(target, keys);
	if (!read) {
		return undefined;
	}
	const { entityType, instanceClient } = target;
	return {
		read: async () => {
			const verdict = judge(await read());
			return verdict.kind === 'notApplied' ? { kind: 'notApplied', sameNode: entityType === 'instance' } : verdict;
		},
		connectionGeneration: () => connectionGenerationOf(instanceClient),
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
 *
 * Only while the client's connection generation holds: a Fabric Connect reconnect moves it and may be another
 * identity, whose view of the records says nothing about the write, and an empty one would confirm a delete. A
 * session cookie replaced from another tab moves no generation.
 */
export async function settleByReadBack<T>(
	write: () => Promise<T>,
	readBack: ReadBack | undefined,
	notApplied: NotAppliedCopy,
): Promise<ReadBackSettled<T>> {
	// Before the write: the read-back is a new request, stamped with whatever connection is current when it starts.
	const generation = readBack?.connectionGeneration();
	try {
		return await write();
	} catch (error) {
		if (!readBack || !isUnknownWriteOutcome(error) || readBack.connectionGeneration() !== generation) {
			throw error;
		}
		let verdict: ReadBackVerdict;
		try {
			verdict = await readBack.read();
		} catch {
			// A read lost to a replaced connection isn't Harper failing one, so the grid still refetches.
			if (readBack.connectionGeneration() === generation && typeof error === 'object' && error !== null) {
				failedReadBacks.add(error);
			}
			throw error;
		}
		if (readBack.connectionGeneration() !== generation) {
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
		throw new ReadBackInconclusiveError(verdict.message ?? INCONCLUSIVE_READ_BACK_MESSAGE, {
			cause: error,
			storedUnchanged: verdict.storedUnchanged,
		});
	}
}
