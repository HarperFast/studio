/**
 * Parses an uploaded JSON file into records for the `insert` operation.
 * Accepts an array of objects or a single object (wrapped into a one-record array).
 * Throws a user-facing Error for anything else.
 */
export function parseJsonRecords(text: string): object[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error('The file is not valid JSON.');
	}
	if (hasNonFiniteNumber(parsed)) {
		throw new Error('The file has a number too large to store; write it as a string instead.');
	}
	const records = Array.isArray(parsed) ? parsed : [parsed];
	if (records.length === 0) {
		throw new Error('The JSON file contains no records.');
	}
	if (records.some((record) => typeof record !== 'object' || record === null || Array.isArray(record))) {
		throw new Error('The JSON file must contain an object or an array of objects.');
	}
	return records as object[];
}

// JSON has no Infinity, so one in the parsed tree is a number too large for a double.
function hasNonFiniteNumber(root: unknown): boolean {
	const pending: object[] = [];
	const nonFinite = (value: unknown): boolean => {
		if (typeof value === 'number') {
			return !Number.isFinite(value);
		}
		if (value !== null && typeof value === 'object') {
			pending.push(value);
		}
		return false;
	};
	if (nonFinite(root)) {
		return true;
	}
	for (let value = pending.pop(); value; value = pending.pop()) {
		if (Array.isArray(value)) {
			for (const item of value) {
				if (nonFinite(item)) {
					return true;
				}
			}
		} else {
			for (const key in value) {
				if (nonFinite((value as Record<string, unknown>)[key])) {
					return true;
				}
			}
		}
	}
	return false;
}
