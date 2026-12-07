/**
 * A JSON export: Harper's answer to the export's search, written as it came. Re-serializing it would
 * round a `BigInt` Harper wrote as bare digits, which this file keeps exactly. It is parsed only to
 * refuse an answer that isn't a list of records.
 */
export function tableJsonBlob(data: unknown): Blob {
	const text = typeof data === 'string' ? data : JSON.stringify(data);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = undefined;
	}
	if (!Array.isArray(parsed)) {
		throw new Error('The export did not come back as a list of records.');
	}
	return new Blob([text], { type: 'application/json' });
}
