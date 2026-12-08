import { summarizeNumberArray } from '@/features/instance/databases/functions/vectorAttributes';

const MAX_DEPTH = 64;
const PLACEHOLDER = '…';

/**
 * A cell's text, the same whether the row was read as JSON or as CBOR: what JSON turns into an ISO string,
 * a Buffer object, `{}` or `null`, CBOR delivers as a Date, bytes, a Map or a non-finite number, so those
 * are written as JSON would have, while a BigInt keeps all its digits. Never throws, so one odd value can't
 * take down the grid.
 */
export function formatCellValue(value: unknown): string | null {
	if (value == null) {
		return null;
	}
	if (typeof value !== 'object') {
		return typeof value === 'number' && !Number.isFinite(value) ? null : String(value);
	}
	const summary = summarizeNumberArray(value);
	if (summary !== undefined) {
		return summary;
	}
	const written = writeJson(value, []);
	return written === undefined || written === 'null' ? null : unquoted(written);
}

function unquoted(written: string): string {
	return written.startsWith('"') ? (JSON.parse(written) as string) : written;
}

/** `JSON.stringify`'s rules, except that a BigInt is written as its digits instead of throwing. */
function writeJson(value: unknown, ancestors: object[]): string | undefined {
	switch (typeof value) {
		case 'string':
			return JSON.stringify(value);
		case 'number':
			return Number.isFinite(value) ? String(value) : 'null';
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
	if (ancestors.includes(value) || ancestors.length >= MAX_DEPTH) {
		return JSON.stringify(PLACEHOLDER);
	}
	const inner = [...ancestors, value];
	if (value instanceof Uint8Array) {
		// Harper's own JSON answer holds bytes as a Node Buffer, which serializes this way.
		return `{"type":"Buffer","data":[${value.join(',')}]}`;
	}
	const toJSON = (value as { toJSON?: unknown }).toJSON;
	if (typeof toJSON === 'function') {
		let replacement: unknown;
		try {
			replacement = toJSON.call(value);
		} catch {
			return JSON.stringify(PLACEHOLDER);
		}
		return writeJson(replacement, inner);
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => writeJson(item, inner) ?? 'null').join(',')}]`;
	}
	const members: string[] = [];
	for (const key of Object.keys(value)) {
		const member = writeJson((value as Record<string, unknown>)[key], inner);
		if (member !== undefined) {
			members.push(`${JSON.stringify(key)}:${member}`);
		}
	}
	return `{${members.join(',')}}`;
}
