import { locationOfOffset, type ParsedRecordJson, type RecordJsonValue, recordShapeError } from './recordEditorJson';

/**
 * The record editor's text form: JSON, plus JavaScript literal syntax for the values Harper stores that
 * JSON cannot carry — `new Date("…")`, `new Map([[key, value]])`, `Uint8Array.fromHex("…")`, `123n`, and a
 * top-level `undefined`. Every JSON record is valid input.
 *
 * Parsed by hand, never evaluated: record contents come from any app writer, and Studio's origin holds
 * instance credentials. The accepted set is what survives a CBOR round trip through Harper (verified on
 * 5.4.3): a Set is stored as an array and a typed array other than Uint8Array as bytes, so neither is
 * offered; `NaN`/`Infinity` are stored as `null`, so they are refused rather than silently changed.
 */

/** Deeper than any record the editor needs, and shallow enough that a recursive walk can't exhaust the stack. */
export const MAX_RECORD_DEPTH = 256;

/** A record holding more binary than this opens view-only: as hex it would stall formatting and swamp the editor. */
export const MAX_EDITABLE_BYTES = 1 << 20;

const INDENT = '    ';

interface Walk {
	open: Set<object>;
	bytes: number;
}

export class UnrepresentableValueError extends Error {
	constructor(description: string) {
		super(`This record holds ${description}, which the editor can't show as text.`);
		this.name = 'UnrepresentableValueError';
	}
}

/**
 * Format records for the editor. Throws {@link UnrepresentableValueError} rather than writing text the
 * parser would reject or read back as a different value, so a record that can't round-trip is caught when
 * it opens, not at Save.
 */
export function formatRecordLiteral(value: unknown): string {
	return formatValue(value, '', 0, rootRole(value), { open: new Set(), bytes: 0 }, (description) => {
		throw new UnrepresentableValueError(description);
	});
}

/**
 * Format records for reading only: what {@link formatRecordLiteral} would refuse is written as a comment
 * naming it, and the first such value is reported so the editor can say why the record can't be edited.
 * `textBytes` is binary already shown as text, which counts toward {@link MAX_EDITABLE_BYTES}.
 */
export function formatRecordLiteralForViewing(
	value: unknown,
	textBytes = 0,
): { text: string; unrepresentable?: string } {
	let unrepresentable: string | undefined;
	const walk: Walk = { open: new Set(), bytes: textBytes };
	const text = formatValue(value, '', 0, rootRole(value), walk, (description) => {
		unrepresentable ??= new UnrepresentableValueError(description).message;
		return `/* ${description} */`;
	});
	if (walk.bytes > MAX_EDITABLE_BYTES) {
		unrepresentable ??= new UnrepresentableValueError(tooMuchBinary()).message;
	}
	return { text, unrepresentable };
}

type Role = 'recordList' | 'record' | 'attribute' | 'nested';

type Unrepresentable = (description: string) => string;

function rootRole(value: unknown): Role {
	return Array.isArray(value) ? 'recordList' : 'record';
}

function formatValue(
	value: unknown,
	indent: string,
	depth: number,
	role: Role,
	walk: Walk,
	fail: Unrepresentable,
): string {
	if (depth > MAX_RECORD_DEPTH) {
		return fail(`values nested more than ${MAX_RECORD_DEPTH} levels deep`);
	}
	switch (typeof value) {
		case 'string':
			return isWellFormed(value) ? JSON.stringify(value) : fail('a string with an unpaired surrogate');
		case 'boolean':
			return String(value);
		case 'bigint':
			return `${value}n`;
		case 'number':
			if (!Number.isFinite(value)) {
				return fail(`the number ${value}`);
			}
			return JSON.stringify(value);
		case 'undefined':
			if (role !== 'attribute') {
				return fail('an undefined value inside another value');
			}
			return 'undefined';
		case 'object':
			break;
		default:
			return fail(`a ${typeof value}`);
	}
	if (value === null) {
		return 'null';
	}
	if (value instanceof Date) {
		const time = value.getTime();
		return Number.isNaN(time) ? 'new Date(NaN)' : `new Date(${JSON.stringify(value.toISOString())})`;
	}
	if (value instanceof Uint8Array) {
		walk.bytes += value.byteLength;
		if (walk.bytes > MAX_EDITABLE_BYTES) {
			return fail(tooMuchBinary());
		}
		return `Uint8Array.fromHex("${bytesToHex(value)}")`;
	}
	if (walk.open.has(value)) {
		return fail('a value that contains itself');
	}
	walk.open.add(value);
	try {
		const inner = indent + INDENT;
		if (Array.isArray(value)) {
			if (value.length === 0) {
				return '[]';
			}
			// One line for a list of numbers, so an embedding stays one line.
			if (value.every((item) => typeof item === 'number')) {
				return `[${value.map((item) => formatValue(item, inner, depth + 1, 'nested', walk, fail)).join(', ')}]`;
			}
			const itemRole = role === 'recordList' ? 'record' : 'nested';
			return `[\n${
				value.map((item) => inner + formatValue(item, inner, depth + 1, itemRole, walk, fail)).join(',\n')
			}\n${indent}]`;
		}
		if (value instanceof Map) {
			if (value.size === 0) {
				return 'new Map()';
			}
			const entries = Array.from(
				value,
				([key, entry]) =>
					`${inner}[${formatValue(key, inner, depth + 2, 'nested', walk, fail)}, ${
						formatValue(entry, inner, depth + 2, 'nested', walk, fail)
					}]`,
			);
			return `new Map([\n${entries.join(',\n')}\n${indent}])`;
		}
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) {
			return fail(`a ${prototype?.constructor?.name ?? 'non-plain'} value`);
		}
		const keys = Object.keys(value);
		if (keys.length === 0) {
			return '{}';
		}
		if (keys.includes('__proto__')) {
			return fail('a property named __proto__');
		}
		const propertyRole = role === 'record' ? 'attribute' : 'nested';
		return `{\n${
			keys.map((key) =>
				`${inner}${formatValue(key, inner, depth + 1, 'nested', walk, fail)}: ${
					formatValue((value as Record<string, unknown>)[key], inner, depth + 1, propertyRole, walk, fail)
				}`
			).join(',\n')
		}\n${indent}}`;
	} finally {
		walk.open.delete(value);
	}
}

function tooMuchBinary(): string {
	return `more than ${MAX_EDITABLE_BYTES / (1 << 20)} MiB of binary data`;
}

const BYTE_HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));
// No lookbehind: Safari before 16.4 can't parse one.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// ES2024 (Firefox 119, Safari 16.4), newer than the build target, so read at call time with a fallback.
function isWellFormed(text: string): boolean {
	const native = (String.prototype as { isWellFormed?: (this: string) => boolean }).isWellFormed;
	return typeof native === 'function' ? native.call(text) : !LONE_SURROGATE.test(text);
}
// ES2026; Chrome 140, Firefox 133, Safari 18.2.
const nativeToHex = (Uint8Array.prototype as { toHex?: (this: Uint8Array) => string }).toHex;

function bytesToHex(bytes: Uint8Array): string {
	if (nativeToHex) {
		return nativeToHex.call(bytes);
	}
	let hex = '';
	for (const byte of bytes) {
		hex += BYTE_HEX[byte];
	}
	return hex;
}

class LiteralSyntaxError extends Error {
	readonly offset: number;

	constructor(message: string, offset: number) {
		super(message);
		this.offset = offset;
	}
}

export function tryParseRecordLiteral(content: string): ParsedRecordJson {
	if (!content.trim()) {
		return { ok: false, error: { message: 'The editor is empty, so there is nothing to save.' } };
	}
	let value: unknown;
	try {
		value = new LiteralParser(content).parseDocument();
	} catch (error) {
		if (error instanceof LiteralSyntaxError) {
			return {
				ok: false,
				error: { message: error.message, location: locationOfOffset(content, error.offset) },
			};
		}
		throw error;
	}
	const shapeError = recordShapeError(value);
	return shapeError ? { ok: false, error: { message: shapeError } } : { ok: true, value: value as RecordJsonValue };
}

const NUMBER = /-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?(n)?/y;
const IDENTIFIER = /[A-Za-z_$][\w$]*/y;
const HEX = /^(?:[0-9a-fA-F]{2})*$/;
const BACKSLASH = 0x5c;
const QUOTE = 0x22;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
// The ES date-time format, with every field in range: `new Date` reads an out-of-range one with a lenient
// parser in the browser's own zone, or rolls it into the next month. A date alone is UTC, but a time with no
// zone is read in the browser's zone too.
const ISO_DATE =
	/^(\d{4}|\+\d{6}|-(?!0{6})\d{6})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isCalendarDate([, year, month, day]: RegExpExecArray): boolean {
	const y = Number(year);
	const m = Number(month);
	const leap = m === 2 && y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
	return Number(day) <= DAYS_IN_MONTH[m - 1] + (leap ? 1 : 0);
}

class LiteralParser {
	private position = 0;
	private binaryBytes = 0;
	private readonly text: string;

	constructor(text: string) {
		this.text = text;
	}

	parseDocument(): unknown {
		this.skipWhitespace();
		const first = this.text[this.position];
		const value = this.parseValue(0, first === '[' ? 'recordList' : 'record');
		this.skipWhitespace();
		if (this.position < this.text.length) {
			this.fail('Unexpected text after the record');
		}
		return value;
	}

	private parseValue(depth: number, role: Role): unknown {
		if (depth > MAX_RECORD_DEPTH) {
			this.fail(`Values can't be nested more than ${MAX_RECORD_DEPTH} levels deep`);
		}
		this.skipWhitespace();
		const char = this.text[this.position];
		if (char === '{') {
			return this.parseObject(depth, role === 'record' ? 'attribute' : 'nested');
		}
		if (char === '[') {
			return this.parseArray(depth, role === 'recordList' ? 'record' : 'nested');
		}
		if (char === '"') {
			return this.parseString();
		}
		if (char === '-' || (char >= '0' && char <= '9')) {
			return this.parseNumber();
		}
		if (char === undefined) {
			this.fail('Unexpected end of input');
		}
		const start = this.position;
		const word = this.readIdentifier();
		if (!word) {
			this.fail(`Unexpected character ${JSON.stringify(char)}`);
		}
		switch (word) {
			case 'true':
				return true;
			case 'false':
				return false;
			case 'null':
				return null;
			case 'undefined':
				if (role !== 'attribute') {
					this.fail(
						'undefined is only kept as the value of a top-level attribute; Harper drops it anywhere else',
						start,
					);
				}
				return undefined;
			case 'NaN':
			case 'Infinity':
				return this.fail(`Harper stores ${word} as null, so it can't be saved as a number`, start);
			case 'new':
				return this.parseConstructor(depth, start);
			case 'Uint8Array':
				return this.parseUint8ArrayFactory(start);
		}
		this.fail(`Unexpected ${JSON.stringify(word)}`, start);
	}

	private parseObject(depth: number, propertyRole: Role): Record<string, unknown> {
		this.position++;
		const object: Record<string, unknown> = {};
		this.skipWhitespace();
		if (this.consume('}')) {
			return object;
		}
		for (;;) {
			this.skipWhitespace();
			if (this.text[this.position] !== '"') {
				this.fail('Expected a double-quoted property name');
			}
			const keyStart = this.position;
			const key = this.parseString();
			if (key === '__proto__') {
				this.fail("A property can't be named __proto__; Harper refuses it", keyStart);
			}
			this.skipWhitespace();
			this.expect(':', 'Expected ":" after a property name');
			object[key] = this.parseValue(depth + 1, propertyRole);
			this.skipWhitespace();
			if (this.consume('}')) {
				return object;
			}
			this.expect(',', 'Expected "," or "}" after a property value');
		}
	}

	private parseArray(depth: number, itemRole: Role): unknown[] {
		this.position++;
		const array: unknown[] = [];
		this.skipWhitespace();
		if (this.consume(']')) {
			return array;
		}
		for (;;) {
			array.push(this.parseValue(depth + 1, itemRole));
			this.skipWhitespace();
			if (this.consume(']')) {
				return array;
			}
			this.expect(',', 'Expected "," or "]" after an array item');
		}
	}

	private parseString(): string {
		const start = this.position;
		let end = start + 1;
		let plain = true;
		for (;;) {
			const code = this.text.charCodeAt(end);
			if (Number.isNaN(code)) {
				this.fail('Unterminated string', start);
			}
			if (code === BACKSLASH) {
				plain = false;
				end += 2;
				continue;
			}
			if (code === QUOTE) {
				break;
			}
			if (code < 0x20) {
				plain = false;
			}
			end++;
		}
		this.position = end + 1;
		let value: string;
		if (plain) {
			value = this.text.slice(start + 1, end);
		} else {
			try {
				value = JSON.parse(this.text.slice(start, end + 1)) as string;
			} catch {
				this.fail('Invalid string: control characters and bad escapes are not allowed', start);
			}
		}
		if (!isWellFormed(value)) {
			this.fail('Unpaired surrogate: CBOR would carry it as U+FFFD, so the text would change', start);
		}
		return value;
	}

	private parseNumber(): number | bigint {
		const start = this.position;
		NUMBER.lastIndex = start;
		const match = NUMBER.exec(this.text);
		if (!match) {
			if (this.text.startsWith('-Infinity', start)) {
				this.fail("Harper stores -Infinity as null, so it can't be saved as a number");
			}
			this.fail('Invalid number');
		}
		this.position = NUMBER.lastIndex;
		const [literal, fraction, exponent, bigintSuffix] = match;
		if (bigintSuffix) {
			if (fraction || exponent) {
				this.fail('A BigInt literal has to be a whole number', start);
			}
			try {
				return BigInt(literal.slice(0, -1));
			} catch {
				this.fail('Too large for a BigInt in this browser', start);
			}
		}
		const number = Number(literal);
		if (!Number.isFinite(number)) {
			this.fail(
				'Too large for a number: Harper would store it as null. Write it as a BigInt (123n) or a string',
				start,
			);
		}
		return number;
	}

	private parseConstructor(depth: number, start: number): unknown {
		if (!/\s/.test(this.text[this.position] ?? '')) {
			this.fail('Expected a type name after "new"', start);
		}
		this.skipWhitespace();
		const typeStart = this.position;
		const type = this.readIdentifier();
		if (type !== 'Date' && type !== 'Map' && type !== 'Uint8Array') {
			this.fail('Only new Date(…), new Map(…) and new Uint8Array(…) are supported', typeStart);
		}
		this.skipWhitespace();
		this.expect('(', `Expected "(" after new ${type}`);
		this.skipWhitespace();
		switch (type) {
			case 'Date':
				return this.parseDateArguments(typeStart);
			case 'Map':
				return this.parseMapArguments(depth);
			case 'Uint8Array': {
				const bytes = this.parseByteList();
				this.skipWhitespace();
				this.expect(')', 'Expected ")"');
				return bytes;
			}
		}
	}

	private parseDateArguments(typeStart: number): Date {
		const argumentStart = this.position;
		let date: Date;
		if (this.text[this.position] === '"') {
			const text = this.parseString();
			const iso = ISO_DATE.exec(text);
			if (iso?.[4] && !iso[5]) {
				this.fail(
					'Give the time zone, like "2026-01-02T03:04:05.678Z" or "…T05:04:05+02:00": without one, the time would depend on this browser\'s zone',
					argumentStart,
				);
			}
			date = iso && isCalendarDate(iso) ? new Date(text) : new Date(NaN);
			if (Number.isNaN(date.getTime())) {
				this.fail(
					'Not a date this editor can read; use an ISO 8601 string like "2026-01-02T03:04:05.678Z"',
					argumentStart,
				);
			}
		} else if (this.readIdentifierIf('NaN')) {
			date = new Date(NaN);
		} else if (this.text[this.position] === '-' || /\d/.test(this.text[this.position] ?? '')) {
			const time = this.parseNumber();
			if (typeof time === 'bigint') {
				this.fail('new Date() takes milliseconds as a number, not a BigInt', argumentStart);
			}
			date = new Date(time);
			if (Number.isNaN(date.getTime())) {
				this.fail('Out of range for a date: new Date() takes milliseconds within ±8.64e15', argumentStart);
			}
		} else {
			this.fail('new Date() takes an ISO 8601 string or a number of milliseconds', typeStart);
		}
		this.skipWhitespace();
		this.expect(')', 'Expected ")"');
		return date;
	}

	private parseMapArguments(depth: number): Map<unknown, unknown> {
		const map = new Map<unknown, unknown>();
		if (this.consume(')')) {
			return map;
		}
		this.expect('[', 'new Map() takes a list of [key, value] pairs');
		this.skipWhitespace();
		if (!this.consume(']')) {
			for (;;) {
				this.skipWhitespace();
				this.expect('[', 'Each Map entry is a [key, value] pair');
				const key = this.parseValue(depth + 2, 'nested');
				this.skipWhitespace();
				this.expect(',', 'Each Map entry is a [key, value] pair');
				const value = this.parseValue(depth + 2, 'nested');
				this.skipWhitespace();
				this.expect(']', 'Each Map entry is a [key, value] pair');
				map.set(key, value);
				this.skipWhitespace();
				if (this.consume(']')) {
					break;
				}
				this.expect(',', 'Expected "," or "]" after a Map entry');
			}
		}
		this.skipWhitespace();
		this.expect(')', 'Expected ")"');
		return map;
	}

	private parseByteList(): Uint8Array {
		const listStart = this.position;
		this.expect('[', 'new Uint8Array() takes a list of byte values');
		const bytes: number[] = [];
		this.skipWhitespace();
		if (this.consume(']')) {
			return new Uint8Array(0);
		}
		for (;;) {
			this.skipWhitespace();
			const start = this.position;
			const byte = this.parseNumber();
			if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
				this.fail('A byte is a whole number from 0 to 255', start);
			}
			bytes.push(byte);
			this.refuseBinaryPast(bytes.length, listStart);
			this.skipWhitespace();
			if (this.consume(']')) {
				return this.chargeBinary(Uint8Array.from(bytes), listStart);
			}
			this.expect(',', 'Expected "," or "]" after a byte');
		}
	}

	private parseUint8ArrayFactory(start: number): Uint8Array {
		this.expect('.', 'Expected Uint8Array.fromHex(…) or Uint8Array.fromBase64(…)', start);
		const method = this.readIdentifier();
		if (method !== 'fromHex' && method !== 'fromBase64') {
			this.fail('Expected Uint8Array.fromHex(…) or Uint8Array.fromBase64(…)', start);
		}
		this.skipWhitespace();
		this.expect('(', 'Expected "("');
		this.skipWhitespace();
		if (this.text[this.position] !== '"') {
			this.fail(`Uint8Array.${method}() takes a string`);
		}
		const argumentStart = this.position;
		const encoded = this.parseString();
		this.skipWhitespace();
		this.expect(')', 'Expected ")"');
		this.refuseBinaryPast(
			method === 'fromHex' ? Math.floor(encoded.length / 2) : base64Length(encoded),
			argumentStart,
		);
		const bytes = method === 'fromHex' ? hexToBytes(encoded) : base64ToBytes(encoded);
		if (!bytes) {
			this.fail(
				method === 'fromHex'
					? 'Not valid hex: use pairs of 0-9 and a-f'
					: 'Not valid base64',
				argumentStart,
			);
		}
		return this.chargeBinary(bytes, argumentStart);
	}

	/** Held to the formatter's budget: past it, the record would reopen view-only. */
	private chargeBinary(bytes: Uint8Array, start: number): Uint8Array {
		this.refuseBinaryPast(bytes.byteLength, start);
		this.binaryBytes += bytes.byteLength;
		return bytes;
	}

	private refuseBinaryPast(bytes: number, start: number): void {
		if (this.binaryBytes + bytes > MAX_EDITABLE_BYTES) {
			this.fail(`The editor can't save ${tooMuchBinary()}`, start);
		}
	}

	private skipWhitespace(): void {
		for (;;) {
			const char = this.text[this.position];
			if (char === ' ' || char === '\n' || char === '\t' || char === '\r') {
				this.position++;
			} else {
				return;
			}
		}
	}

	private readIdentifier(): string {
		IDENTIFIER.lastIndex = this.position;
		const match = IDENTIFIER.exec(this.text);
		if (!match) {
			return '';
		}
		this.position = IDENTIFIER.lastIndex;
		return match[0];
	}

	private readIdentifierIf(word: string): boolean {
		const start = this.position;
		if (this.readIdentifier() === word) {
			return true;
		}
		this.position = start;
		return false;
	}

	private consume(char: string): boolean {
		if (this.text[this.position] === char) {
			this.position++;
			return true;
		}
		return false;
	}

	private expect(char: string, message: string, offset = this.position): void {
		if (!this.consume(char)) {
			this.fail(message, offset);
		}
	}

	private fail(message: string, offset = this.position): never {
		throw new LiteralSyntaxError(message, offset);
	}
}

function hexToBytes(hex: string): Uint8Array | undefined {
	if (!HEX.test(hex)) {
		return undefined;
	}
	const bytes = new Uint8Array(hex.length / 2);
	for (let index = 0; index < bytes.length; index++) {
		bytes[index] = (nibble(hex.charCodeAt(index * 2)) << 4) | nibble(hex.charCodeAt(index * 2 + 1));
	}
	return bytes;
}

// Only for a character `HEX` has already checked.
function nibble(code: number): number {
	return code <= 0x39 ? code - 0x30 : (code | 0x20) - 0x57;
}

function base64ToBytes(encoded: string): Uint8Array | undefined {
	const compact = encoded.replace(/\s+/g, '');
	if (!BASE64.test(compact) || compact.replace(/=+$/, '').length % 4 === 1) {
		return undefined;
	}
	let binary: string;
	try {
		binary = atob(compact.padEnd(Math.ceil(compact.length / 4) * 4, '='));
	} catch {
		return undefined;
	}
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

/** Read from the length alone, so an oversized literal is refused before it is decoded. */
function base64Length(encoded: string): number {
	const digits = encoded.replace(/[\s=]+/g, '').length;
	return Math.floor((digits * 3) / 4);
}
