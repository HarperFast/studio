/** One edited record's merge payload: its primary key plus only the top-level attributes it changed. */
export interface RecordAttributeChange {
	record: Record<string, unknown>;
	changed: string[];
}

/**
 * What an `update` save has to send: for each edited record, its key and the top-level attributes whose
 * value differs from the record the editor opened with. Records with no change are left out.
 *
 * Sending the whole record rewrote every attribute on every save — through JSON, a Map became `{}`, a
 * BigInt above 2^53 was rounded and binary became `{type, data}` (studio#1255) — and it also reverted any
 * other writer's change to an attribute this edit never touched. A merge only touches the attributes it
 * names, so naming just the edited ones leaves the rest exactly as stored.
 *
 * Removed attributes are not reported: dropping one needs `put` (see `removedRecordAttributes`), which
 * the editor routes before this is consulted. A change anywhere inside a top-level attribute sends that
 * whole attribute, which is what `update` does to a nested value anyway (it replaces it).
 *
 * Records are paired by primary key, as `removedRecordAttributes` pairs them; an edited record with no
 * stored counterpart is sent whole, so Harper's `skipped_hashes` reports it rather than it vanishing.
 */
export function changedRecordAttributes(
	baselineRecords: readonly Record<string, unknown>[],
	editedRecords: readonly Record<string, unknown>[],
	primaryKey: string,
): RecordAttributeChange[] {
	const baselineById = new Map(baselineRecords.map((record) => [record[primaryKey], record]));
	const changes: RecordAttributeChange[] = [];
	for (const edited of editedRecords) {
		const baseline = edited[primaryKey] == null ? undefined : baselineById.get(edited[primaryKey]);
		if (!baseline) {
			changes.push({ record: edited, changed: Object.keys(edited).filter((attribute) => attribute !== primaryKey) });
			continue;
		}
		const changed = Object.keys(edited).filter((attribute) =>
			attribute !== primaryKey
			&& (!Object.hasOwn(baseline, attribute) || !recordValuesEqual(baseline[attribute], edited[attribute]))
		);
		if (changed.length) {
			const record: Record<string, unknown> = { [primaryKey]: edited[primaryKey] };
			for (const attribute of changed) {
				record[attribute] = edited[attribute];
			}
			changes.push({ record, changed });
		}
	}
	return changes;
}

/**
 * Value equality for the types the record editor's literal form produces: a Date by its time, a Map by
 * its entries in order (Harper keeps insertion order), a Uint8Array by its bytes, a plain object by its
 * own keys regardless of order. Numbers compare with `===`, so `-0` equals `0` (Harper stores both as
 * `0`). Inputs come from the parser, which bounds their depth.
 */
export function recordValuesEqual(left: unknown, right: unknown): boolean {
	if (left === right) {
		return true;
	}
	if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
		return false;
	}
	if (left instanceof Date || right instanceof Date) {
		return left instanceof Date && right instanceof Date && Object.is(left.getTime(), right.getTime());
	}
	if (left instanceof Uint8Array || right instanceof Uint8Array) {
		return left instanceof Uint8Array && right instanceof Uint8Array && left.length === right.length
			&& left.every((byte, index) => byte === right[index]);
	}
	if (left instanceof Map || right instanceof Map) {
		if (!(left instanceof Map && right instanceof Map) || left.size !== right.size) {
			return false;
		}
		const rightEntries = right.entries();
		for (const [key, value] of left) {
			const [rightKey, rightValue] = rightEntries.next().value as [unknown, unknown];
			if (!recordValuesEqual(key, rightKey) || !recordValuesEqual(value, rightValue)) {
				return false;
			}
		}
		return true;
	}
	if (Array.isArray(left) || Array.isArray(right)) {
		return Array.isArray(left) && Array.isArray(right) && left.length === right.length
			&& left.every((item, index) => recordValuesEqual(item, right[index]));
	}
	const leftKeys = Object.keys(left);
	if (leftKeys.length !== Object.keys(right).length) {
		return false;
	}
	return leftKeys.every((key) =>
		Object.hasOwn(right, key)
		&& recordValuesEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
	);
}

/**
 * Whether a value holds anything JSON can't carry faithfully. A connection through Fabric's proxy is
 * JSON past central manager whatever Studio sends (host-manager `helpers/common.js` stringifies the
 * body), so such a value would be stored changed or refused.
 */
export function containsNonJsonValue(value: unknown): boolean {
	switch (typeof value) {
		case 'string':
		case 'boolean':
			return false;
		case 'number':
			return !Number.isFinite(value);
		case 'object':
			break;
		default:
			return true;
	}
	if (value === null) {
		return false;
	}
	if (Array.isArray(value)) {
		return value.some(containsNonJsonValue);
	}
	if (Object.getPrototypeOf(value) !== Object.prototype) {
		return true;
	}
	return Object.values(value).some(containsNonJsonValue);
}
