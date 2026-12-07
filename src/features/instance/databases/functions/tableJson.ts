const NOT_A_LIST = 'The export did not come back as a list of records.';

/**
 * A JSON export: Harper's answer to the export's search, written as it came. Re-serializing it would
 * round a `BigInt` Harper wrote as bare digits, which this file keeps exactly.
 */
export function tableJsonBlob(data: unknown): Blob {
	if (typeof data !== 'string') {
		if (!Array.isArray(data)) {
			throw new Error(NOT_A_LIST);
		}
		return new Blob([JSON.stringify(data)], { type: 'application/json' });
	}
	if (!isBracketed(data)) {
		throw new Error(NOT_A_LIST);
	}
	return new Blob([data], { type: 'application/json' });
}

// Only the outer brackets are checked: parsing an export of up to a million records just to see its
// shape would hold every record beside the text.
function isBracketed(text: string): boolean {
	let start = 0;
	while (start < text.length && isJsonWhitespace(text.charCodeAt(start))) {
		start++;
	}
	let end = text.length - 1;
	while (end > start && isJsonWhitespace(text.charCodeAt(end))) {
		end--;
	}
	return text[start] === '[' && text[end] === ']';
}

function isJsonWhitespace(code: number): boolean {
	return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}
