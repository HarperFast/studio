import { summarizeNumberArray } from '@/features/instance/databases/functions/vectorAttributes';

const MAX_DEPTH = 64;
const PLACEHOLDER = '…';

/**
 * A cell's text, the same whether the row was read as JSON or as CBOR: what JSON turns into an ISO string,
 * a Buffer object or `null`, CBOR delivers as a Date, bytes or a non-finite number, so those are written as
 * JSON would have. A BigInt, and a whole number past 2^53, show all their digits, and a Map its entries.
 * Never throws, so one odd value can't take down the grid.
 */
export function formatCellValue(value: unknown): string | null {
	if (value == null) {
		return null;
	}
	if (typeof value === 'number') {
		return Number.isFinite(value) ? digits(value) : null;
	}
	if (typeof value !== 'object') {
		return String(value);
	}
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : value.toISOString();
	}
	const summary = summarizeNumberArray(value);
	if (summary !== undefined) {
		return summary;
	}
	const written = writeJson(value, []);
	return written === undefined || written === 'null' ? null : unquoted(written);
}

// A filter's text, which the cast reads back exactly: every digit at any size, where a cell stops at 64 bits.
export function exactText(value: unknown): string {
	return typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
		? BigInt(value).toString()
		: String(value);
}

// `String(2 ** 55)` is the shortest text that reads back as that double, 36028797018963970, not its value. Past
// 64 bits a double is more likely a float than a count, and its digits would run to hundreds.
function digits(value: number): string {
	return Number.isInteger(value) && !Number.isSafeInteger(value) && Math.abs(value) < 2 ** 64
		? BigInt(value).toString()
		: String(value);
}

function mapKeyText(key: unknown, ancestors: object[]): string {
	if (typeof key === 'string') {
		return key;
	}
	const written = writeJson(key, ancestors);
	return written === undefined ? PLACEHOLDER : unquoted(written);
}

function unquoted(written: string): string {
	return written.startsWith('"') ? (JSON.parse(written) as string) : written;
}

function writeJson(value: unknown, ancestors: object[]): string | undefined {
	switch (typeof value) {
		case 'string':
			return JSON.stringify(value);
		case 'number':
			return Number.isFinite(value) ? digits(value) : 'null';
		case 'boolean':
			return String(value);
		case 'bigint':
			return value.toString();
	}
	if (value === null) {
		return 'null';
	}
	if (typeof value !== 'object') {
		return undefined;
	}
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? 'null' : `"${value.toISOString()}"`;
	}
	if (value instanceof Uint8Array) {
		// Harper's own JSON answer holds bytes as a Node Buffer, which serializes this way.
		return `{"type":"Buffer","data":[${value.join(',')}]}`;
	}
	if (ancestors.includes(value) || ancestors.length >= MAX_DEPTH) {
		return JSON.stringify(PLACEHOLDER);
	}
	ancestors.push(value);
	try {
		return writeContainer(value, ancestors);
	} finally {
		ancestors.pop();
	}
}

function writeContainer(value: object, ancestors: object[]): string | undefined {
	const toJSON = (value as { toJSON?: unknown }).toJSON;
	if (typeof toJSON === 'function') {
		let replacement: unknown;
		try {
			replacement = toJSON.call(value);
		} catch {
			return JSON.stringify(PLACEHOLDER);
		}
		return writeJson(replacement, ancestors);
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => writeJson(item, ancestors) ?? 'null').join(',')}]`;
	}
	const members: string[] = [];
	const add = (key: string, member: unknown) => {
		const written = writeJson(member, ancestors);
		if (written !== undefined) {
			members.push(`${JSON.stringify(key)}:${written}`);
		}
	};
	if (value instanceof Map) {
		for (const [key, member] of value) {
			add(mapKeyText(key, ancestors), member);
		}
	} else {
		for (const key of Object.keys(value)) {
			add(key, (value as Record<string, unknown>)[key]);
		}
	}
	return `{${members.join(',')}}`;
}
