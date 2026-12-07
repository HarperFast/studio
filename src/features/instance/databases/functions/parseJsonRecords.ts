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
	const pending = [root];
	while (pending.length) {
		const value = pending.pop();
		if (typeof value === 'number' && !Number.isFinite(value)) {
			return true;
		}
		if (value !== null && typeof value === 'object') {
			for (const child of Object.values(value)) {
				pending.push(child);
			}
		}
	}
	return false;
}
