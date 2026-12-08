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

/** Finds stored records by key without a scan per lookup; a batch can hold thousands. */
function keyIndex(records: readonly StoredRecord[], primaryKey: string): (key: unknown) => StoredRecord | undefined {
	const byPrimitive = new Map<unknown, StoredRecord>();
	const others: StoredRecord[] = [];
	for (const record of records) {
		const key = record[primaryKey];
		if (typeof key === 'string' || typeof key === 'number') {
			byPrimitive.set(key, record);
		} else {
			others.push(record);
		}
	}
	return (key) =>
		typeof key === 'string' || typeof key === 'number'
			? byPrimitive.get(key)
			: others.find((record) => recordValuesEqual(record[primaryKey], key));
}

/** `search_by_id` fills every table attribute a record lacks with `null`, so a read can't tell null from absent. */
function storedValue(value: unknown): unknown {
	return value ?? null;
}

function comparable(record: StoredRecord, ignored: ReadonlySet<string>): StoredRecord {
	const kept: StoredRecord = {};
	for (const [attribute, value] of Object.entries(record)) {
		if (storedValue(value) !== null && !ignored.has(attribute)) {
			kept[attribute] = value;
		}
	}
	return kept;
}

function sameRecord(stored: StoredRecord | undefined, record: StoredRecord, ignored: ReadonlySet<string>): boolean {
	return stored !== undefined && recordValuesEqual(comparable(stored, ignored), comparable(record, ignored));
}

/**
 * The stored records are exactly what the editor loaded, so nothing landed and the editor's draft is still
 * written against current data. Whole records, not just the edited attributes: a refetch that brought a
 * different record would reset the draft, and "your edit is still in the editor" would then be untrue.
 */
function unchangedSince(
	stored: readonly StoredRecord[],
	find: (key: unknown) => StoredRecord | undefined,
	before: readonly StoredRecord[],
	primaryKey: string,
	ignored: ReadonlySet<string>,
): boolean {
	return stored.length === before.length
		&& before.every((record) => sameRecord(find(record[primaryKey]), record, ignored));
}

interface EditReadBack {
	answer: unknown;
	sent: readonly StoredRecord[];
	/** The records as the editor loaded them, if it loaded them from storage. */
	before: readonly StoredRecord[] | undefined;
	primaryKey: string;
	/** Attributes a read can't compare with what was sent: server timestamps, synthetic attributes, Blobs. */
	ignored: readonly string[];
}

type Holds = (stored: StoredRecord | undefined, record: StoredRecord, ignored: ReadonlySet<string>) => boolean;

const UNREADABLE_CHANGE_MESSAGE =
	"Harper didn't confirm the change, and reading the stored records back can't show whether it landed.";

/** Not even as `null`: a read leaves out an attribute it may not show (attribute permissions) or a table lacks. */
function lacksSentValue(stored: StoredRecord | undefined, record: StoredRecord): boolean {
	return stored !== undefined
		&& Object.entries(record).some(([attribute, value]) => value != null && !(attribute in stored));
}

/**
 * Unchanged records say a write didn't land only if they could have shown it: not when they held the change before
 * it, and not when a read leaves out an attribute it set.
 */
function judgeEdit({ answer, sent, before, primaryKey, ignored }: EditReadBack, holds: Holds): ReadBackVerdict {
	const stored = storedRecords(answer);
	const find = keyIndex(stored, primaryKey);
	const ignoredSet = new Set(ignored);
	const holdsAll = (lookup: (key: unknown) => StoredRecord | undefined) =>
		sent.every((record) => holds(lookup(record[primaryKey]), record, ignoredSet));
	const unchanged = before !== undefined && unchangedSince(stored, find, before, primaryKey, ignoredSet);
	if (
		(before !== undefined && holdsAll(keyIndex(before, primaryKey)))
		|| sent.some((record) => lacksSentValue(find(record[primaryKey]), record))
	) {
		return { kind: 'inconclusive', message: UNREADABLE_CHANGE_MESSAGE, storedUnchanged: unchanged };
	}
	if (holdsAll(find)) {
		return { kind: 'applied' };
	}
	return unchanged ? { kind: 'notApplied' } : { kind: 'inconclusive' };
}

const holdsMerged: Holds = (stored, record) =>
	stored !== undefined
	&& Object.keys(record).every((attribute) =>
		recordValuesEqual(storedValue(stored[attribute]), storedValue(record[attribute]))
	);

/** `update` merges: each record holds every attribute sent at the value sent. */
export function judgeMergeReadBack(readBack: EditReadBack): ReadBackVerdict {
	return judgeEdit(readBack, holdsMerged);
}

/** `put` replaces: each stored record is exactly the record sent. */
export function judgeReplaceReadBack(readBack: EditReadBack): ReadBackVerdict {
	return judgeEdit(readBack, sameRecord);
}

/** A record setting one can't be checked against what is stored. */
export function setsIgnoredAttribute(sent: readonly StoredRecord[], ignored: readonly string[]): boolean {
	const ignoredSet = new Set(ignored);
	return sent.some((record) =>
		Object.entries(record).some(([attribute, value]) => value != null && ignoredSet.has(attribute))
	);
}

/**
 * Applied when each record is stored exactly as sent, and not applied when none is stored. An insert skips a key
 * that is already stored, so a stored record with anything more, including a value the read doesn't compare, is
 * inconclusive, as is a batch that repeats a key.
 */
export function judgeInsertReadBack(
	{ answer, sent, primaryKey, ignored }: Pick<EditReadBack, 'answer' | 'sent' | 'primaryKey' | 'ignored'>,
): ReadBackVerdict {
	const stored = storedRecords(answer);
	const uncompared = ignored.filter((attribute) => !SERVER_OWNED_ATTRIBUTES.includes(attribute));
	if (
		new Set(sent.map((record) => record[primaryKey])).size !== sent.length
		|| setsIgnoredAttribute(sent, ignored)
		|| stored.some((record) => uncompared.some((attribute) => storedValue(record[attribute]) !== null))
	) {
		return { kind: 'inconclusive' };
	}
	const find = keyIndex(stored, primaryKey);
	const ignoredSet = new Set(ignored);
	if (sent.every((record) => sameRecord(find(record[primaryKey]), record, ignoredSet))) {
		return { kind: 'applied' };
	}
	return stored.length === 0 ? { kind: 'notApplied' } : { kind: 'inconclusive' };
}

/**
 * Applied when nothing is stored under the keys, not applied when every key still is. A stored record that matches
 * none of the keys is inconclusive rather than "gone": its key may have come back as another type.
 */
export function judgeDeleteReadBack(
	{ answer, keys, primaryKey }: { answer: unknown; keys: readonly unknown[]; primaryKey: string },
): ReadBackVerdict {
	const stored = storedRecords(answer);
	if (stored.length === 0) {
		return { kind: 'applied' };
	}
	const find = keyIndex(stored, primaryKey);
	const remaining = keys.filter((key) => find(key) !== undefined).length;
	if (remaining === keys.length) {
		return { kind: 'notApplied' };
	}
	if (remaining === 0) {
		return { kind: 'inconclusive' };
	}
	return {
		kind: 'inconclusive',
		message: `Harper didn't confirm the delete, and ${remaining} of ${
			pluralize(keys.length, 'record is', 'records are')
		} still stored.`,
	};
}
