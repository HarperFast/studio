/**
 * Parses an uploaded JSON file into records for the `insert` operation.
 * Accepts an array of objects or a single object (wrapped into a one-record array).
 * Throws a user-facing Error for anything else.
 */
// Overflow needs a three-digit exponent or, as JSON forbids leading zeros, 210 integer digits under a
// two-digit one; most files have neither and skip the slower reviver.
const MAY_OVERFLOW = /[eE][+-]?\d{3}|\d{210}/;

export function parseJsonRecords(text: string): object[] {
	let parsed: unknown;
	let overflowed = false;
	try {
		parsed = MAY_OVERFLOW.test(text)
			? JSON.parse(text, (_key, value: unknown) => {
				overflowed ||= typeof value === 'number' && !Number.isFinite(value);
				return value;
			})
			: JSON.parse(text);
	} catch {
		throw new Error('The file is not valid JSON.');
	}
	if (overflowed) {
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
