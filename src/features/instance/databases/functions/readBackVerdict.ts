import type { ReadBackVerdict } from '@/integrations/api/instance/database/readBackWrite';
import { pluralize } from '@/lib/pluralize';
import { recordValuesEqual } from './changedRecordAttributes';

type StoredRecord = Record<string, unknown>;

/** Harper sets these on every write, so they say nothing about whether a record's own values moved. */
export const SERVER_OWNED_ATTRIBUTES: readonly string[] = ['__createdtime__', '__updatedtime__'];

/**
 * The stored records, as `search_by_id` returned them. Anything but a list of records throws, which the read-back
 * treats as a read that failed rather than as evidence either way.
 */
function storedRecords(answer: unknown): StoredRecord[] {
	if (
		!Array.isArray(answer)
		|| !answer.every((record) => typeof record === 'object' && record !== null && !Array.isArray(record))
	) {
		throw new Error("Harper's answer wasn't a list of records.");
	}
	return answer as StoredRecord[];
}

function findByKey(records: readonly StoredRecord[], primaryKey: string, key: unknown): StoredRecord | undefined {
	return records.find((record) => recordValuesEqual(record[primaryKey], key));
}

function without(record: StoredRecord, ignored: readonly string[]): StoredRecord {
	const kept: StoredRecord = {};
	for (const [attribute, value] of Object.entries(record)) {
		if (!ignored.includes(attribute)) {
			kept[attribute] = value;
		}
	}
	return kept;
}

/**
 * Every record holds each attribute it was sent with, at the value it was sent. An attribute sent as `undefined` is
 * held by a record that lacks it, which is how storage reads it back.
 */
function holdsAttributes(stored: readonly StoredRecord[], sent: readonly StoredRecord[], primaryKey: string): boolean {
	return sent.every((record) => {
		const found = findByKey(stored, primaryKey, record[primaryKey]);
		return found !== undefined
			&& Object.keys(record).every((attribute) => recordValuesEqual(found[attribute], record[attribute]));
	});
}

/**
 * The stored records are exactly what the editor loaded, so nothing landed and the editor's draft is still
 * written against current data. Whole records, not just the edited attributes: a refetch that brought a
 * different record would reset the draft, and "your edit is still in the editor" would then be untrue.
 */
function unchangedSince(
	stored: readonly StoredRecord[],
	before: readonly StoredRecord[],
	primaryKey: string,
	ignored: readonly string[],
): boolean {
	return stored.length === before.length
		&& before.every((record) => {
			const found = findByKey(stored, primaryKey, record[primaryKey]);
			return found !== undefined && recordValuesEqual(without(found, ignored), without(record, ignored));
		});
}

export interface EditReadBack {
	/** `search_by_id`'s answer for the edited records' keys. */
	answer: unknown;
	/** The records as sent. */
	sent: readonly StoredRecord[];
	/** The records as the editor loaded them, if it loaded them from storage. */
	before: readonly StoredRecord[] | undefined;
	primaryKey: string;
	/** Attributes a write never sets: server-owned timestamps, synthetic attributes, Blobs the editor won't write. */
	ignored: readonly string[];
}

/** After an `update`, which merges: applied when every attribute sent is stored at the value sent. */
export function judgeMergeReadBack({ answer, sent, before, primaryKey, ignored }: EditReadBack): ReadBackVerdict {
	const stored = storedRecords(answer);
	if (holdsAttributes(stored, sent, primaryKey)) {
		return { kind: 'applied' };
	}
	return before && unchangedSince(stored, before, primaryKey, ignored)
		? { kind: 'notApplied' }
		: { kind: 'inconclusive' };
}

/** After a `put`, which replaces: applied when each stored record is exactly the record sent. */
export function judgeReplaceReadBack({ answer, sent, before, primaryKey, ignored }: EditReadBack): ReadBackVerdict {
	const stored = storedRecords(answer);
	const replaced = sent.every((record) => {
		const found = findByKey(stored, primaryKey, record[primaryKey]);
		return found !== undefined && recordValuesEqual(without(found, ignored), without(record, ignored));
	});
	if (replaced) {
		return { kind: 'applied' };
	}
	return before && unchangedSince(stored, before, primaryKey, ignored)
		? { kind: 'notApplied' }
		: { kind: 'inconclusive' };
}

/**
 * After an `insert` of records that all carry their key: applied when each is stored with the values sent, not
 * applied when none is stored. A record that was already stored under that key, with other values, is one the
 * insert would have skipped, so that is inconclusive.
 */
export function judgeInsertReadBack(
	{ answer, sent, primaryKey }: Pick<EditReadBack, 'answer' | 'sent' | 'primaryKey'>,
): ReadBackVerdict {
	const stored = storedRecords(answer);
	if (holdsAttributes(stored, sent, primaryKey)) {
		return { kind: 'applied' };
	}
	return stored.length === 0 ? { kind: 'notApplied' } : { kind: 'inconclusive' };
}

/** After a `delete`: applied when none of the keys is stored, not applied when all still are. */
export function judgeDeleteReadBack(
	{ answer, keys, primaryKey }: { answer: unknown; keys: readonly unknown[]; primaryKey: string },
): ReadBackVerdict {
	const stored = storedRecords(answer);
	const remaining = keys.filter((key) => findByKey(stored, primaryKey, key) !== undefined).length;
	if (remaining === 0) {
		return { kind: 'applied' };
	}
	if (remaining === keys.length) {
		return { kind: 'notApplied' };
	}
	return {
		kind: 'inconclusive',
		message: `Harper didn't confirm the delete, and ${remaining} of ${
			pluralize(keys.length, 'record is', 'records are')
		} still stored.`,
	};
}
