import { describe, expect, it, vi } from 'vitest';
import {
	formatRecordLiteral,
	formatRecordLiteralForViewing,
	MAX_EDITABLE_BYTES,
	MAX_RECORD_DEPTH,
	tryParseRecordLiteral,
	UnrepresentableValueError,
} from './recordLiteral';

function parse(text: string) {
	const parsed = tryParseRecordLiteral(text);
	if (!parsed.ok) {
		throw new Error(`expected a parse, got: ${parsed.error.message}`);
	}
	return parsed.value;
}

function parseError(text: string) {
	const parsed = tryParseRecordLiteral(text);
	if (parsed.ok) {
		throw new Error('expected a parse error');
	}
	return parsed.error;
}

describe('formatRecordLiteral', () => {
	it('writes a JSON-only record as indented JSON, with a list of numbers on one line', () => {
		const records = [{
			id: 1,
			name: 'Ada',
			tags: ['a', 'b'],
			nested: { ok: true, none: null },
			embedding: [0.25, -1.5, 3],
			empty: {},
			list: [],
		}];
		expect(formatRecordLiteral(records)).toBe(
			JSON.stringify(records, null, 4).replace(/\[\s+0\.25,\s+-1\.5,\s+3\s+\]/, '[0.25, -1.5, 3]'),
		);
	});

	it('writes every type Harper keeps as a literal', () => {
		const text = formatRecordLiteral([{
			id: 'o1',
			when: new Date('2026-01-02T03:04:05.678Z'),
			invalid: new Date(NaN),
			lookup: new Map<unknown, unknown>([[1, 'a'], ['k', { x: 1n }]]),
			none: new Map(),
			bytes: new Uint8Array([0, 15, 255]),
			big: 12345678901234567890n,
			gone: undefined,
		}]);
		expect(text).toBe(`[
    {
        "id": "o1",
        "when": new Date("2026-01-02T03:04:05.678Z"),
        "invalid": new Date(NaN),
        "lookup": new Map([
            [1, "a"],
            ["k", {
                "x": 1n
            }]
        ]),
        "none": new Map(),
        "bytes": Uint8Array.fromHex("000fff"),
        "big": 12345678901234567890n,
        "gone": undefined
    }
]`);
	});

	it('round-trips through the parser to equal values', () => {
		const records = [{
			id: 'o1',
			when: new Date('2026-01-02T03:04:05.678Z'),
			lookup: new Map<unknown, unknown>([[new Date(0), new Uint8Array([1])], [[1, 2], new Map([['a', -3n]])]]),
			bytes: new Uint8Array([0, 15, 255]),
			big: -(2n ** 70n),
			gone: undefined,
			plain: { a: [1, 'two', { b: null }] },
		}];
		expect(parse(formatRecordLiteral(records))).toEqual(records);
	});

	it('refuses values it has no literal for, rather than writing text that would read back differently', () => {
		for (
			const value of [
				NaN,
				Infinity,
				new Set([1]),
				new Float32Array([1]),
				new (class Tag {})(),
				{ nested: undefined },
				[undefined],
				'lone \ud800',
				{ ['\udc00']: 1 },
				new Map([['\ud800', 1]]),
				new Uint8Array(MAX_EDITABLE_BYTES + 1),
			]
		) {
			expect(() => formatRecordLiteral([{ id: 1, value }])).toThrow(UnrepresentableValueError);
		}
	});

	it('writes binary up to the editable size, and shows a larger value as a placeholder', () => {
		expect(formatRecordLiteral({ b: new Uint8Array(MAX_EDITABLE_BYTES) })).toContain('Uint8Array.fromHex("0000');
		const viewed = formatRecordLiteralForViewing({ b: new Uint8Array(MAX_EDITABLE_BYTES + 1) });
		expect(viewed.text).toContain('/* more than 1 MiB of binary data */');
		expect(viewed.unrepresentable).toMatch(/more than 1 MiB of binary data/);
	});

	it('counts binary across the whole record, so many smaller values open view-only too', () => {
		const over = MAX_EDITABLE_BYTES / 2 + 1;
		expect(() => formatRecordLiteral({ a: new Uint8Array(over), b: new Uint8Array(over) })).toThrow(/more than 1 MiB/);
		expect(() => formatRecordLiteral([{ a: new Uint8Array(over) }, { m: new Map([[1, new Uint8Array(over)]]) }]))
			.toThrow(/more than 1 MiB/);
		expect(formatRecordLiteral({ a: new Uint8Array(over - 2), b: new Uint8Array(over - 2) })).toContain('fromHex');
	});

	it('refuses a cycle and excessive nesting instead of overflowing the stack', () => {
		const cyclic: Record<string, unknown> = { id: 1 };
		cyclic.self = cyclic;
		expect(() => formatRecordLiteral([cyclic])).toThrow(UnrepresentableValueError);

		let deep: unknown = 1;
		for (let level = 0; level < MAX_RECORD_DEPTH + 5; level++) {
			deep = [deep];
		}
		expect(() => formatRecordLiteral([{ id: 1, deep }])).toThrow(UnrepresentableValueError);
	});

	it('allows the same object twice, which is not a cycle', () => {
		const shared = { a: 1 };
		expect(() => formatRecordLiteral([{ id: 1, first: shared, second: shared }])).not.toThrow();
	});
});

describe('formatRecordLiteralForViewing', () => {
	it('matches the editable text for a record it can hold', () => {
		const records = [{ id: 1, when: new Date(0), lookup: new Map([[1, 'a']]) }];

		expect(formatRecordLiteralForViewing(records)).toEqual({ text: formatRecordLiteral(records) });
	});

	it('opens a record holding an own __proto__ key view-only, since the parser would refuse it', () => {
		const { text, unrepresentable } = formatRecordLiteralForViewing(JSON.parse('[{"id": 1, "__proto__": {"x": 1}}]'));

		expect(text).toContain('/* a property named __proto__ */');
		expect(unrepresentable).toMatch(/__proto__/);
	});

	it('reports binary already shown as text that is over the budget on its own', () => {
		expect(formatRecordLiteralForViewing([{ id: 1, notes: 'text' }], MAX_EDITABLE_BYTES + 1).unrepresentable)
			.toMatch(/more than 1 MiB of binary data/);
		expect(formatRecordLiteralForViewing([{ id: 1 }], MAX_EDITABLE_BYTES).unrepresentable).toBeUndefined();
	});

	it('names what it cannot hold in a comment, and reports the first one', () => {
		const { text, unrepresentable } = formatRecordLiteralForViewing([
			{ id: 1, tags: new Set(['a']), ratio: Number.NaN, list: [undefined] },
		]);

		expect(text).toContain('"tags": /* a Set value */');
		expect(text).toContain('"ratio": /* the number NaN */');
		expect(text).toContain('/* an undefined value inside another value */');
		expect(unrepresentable).toBe("This record holds a Set value, which the editor can't show as text.");
	});

	it('stops at the depth limit instead of walking on', () => {
		let deep: unknown = 'bottom';
		for (let level = 0; level < MAX_RECORD_DEPTH * 4; level++) {
			deep = { deep };
		}

		const { text, unrepresentable } = formatRecordLiteralForViewing([{ id: 1, deep }]);

		expect(text).toContain(`/* values nested more than ${MAX_RECORD_DEPTH} levels deep */`);
		expect(text).not.toContain('bottom');
		expect(unrepresentable).toMatch(/nested more than/);
	});
});

describe('tryParseRecordLiteral', () => {
	it('refuses an over-budget literal before decoding it', () => {
		const budget = "The editor can't save more than 1 MiB of binary data";
		const over = '00'.repeat(MAX_EDITABLE_BYTES);
		for (
			const text of [
				`{"id": 1, "b": Uint8Array.fromHex("zz${over}")}`,
				`{"id": 1, "b": Uint8Array.fromBase64("!${'A'.repeat(((MAX_EDITABLE_BYTES + 3) * 4) / 3)}")}`,
				`{"id": 1, "b": new Uint8Array([${'0,'.repeat(MAX_EDITABLE_BYTES + 1)}999])}`,
			]
		) {
			expect(tryParseRecordLiteral(text)).toMatchObject({ ok: false, error: { message: budget } });
		}
	});

	it('refuses more binary than the editor could reopen, summed across every literal', () => {
		const hex = (bytes: number) => '00'.repeat(bytes);
		expect(tryParseRecordLiteral(`{"id": 1, "b": Uint8Array.fromHex("${hex(MAX_EDITABLE_BYTES)}")}`).ok).toBe(true);

		const half = MAX_EDITABLE_BYTES / 2 + 1;
		const base64 = Buffer.from(new Uint8Array(half)).toString('base64');
		for (
			const text of [
				`{"id": 1, "a": Uint8Array.fromHex("${hex(half)}"), "b": Uint8Array.fromBase64("${base64}")}`,
				`{"id": 1, "a": new Uint8Array([1]), "b": Uint8Array.fromHex("${hex(MAX_EDITABLE_BYTES)}")}`,
				`{"id": 1, "b": Uint8Array.fromHex("${hex(MAX_EDITABLE_BYTES)}"), "a": new Uint8Array([1])}`,
			]
		) {
			expect(tryParseRecordLiteral(text)).toMatchObject({
				ok: false,
				error: { message: "The editor can't save more than 1 MiB of binary data" },
			});
		}
	});

	it('accepts any JSON record', () => {
		const json = '[{"id": 1, "name": "Ada \\"the\\" \\u00e9", "n": -1.5e3, "list": [true, false, null], "o": {}}]';
		expect(parse(json)).toEqual(JSON.parse(json));
	});

	it('reads each literal form', () => {
		const [record] = parse(`[{
			"date": new Date("2026-01-02T03:04:05.678Z"),
			"fromMillis": new Date(0),
			"invalid": new Date(NaN),
			"map": new Map([[1, "a"], ["k", new Map()]]),
			"empty": new Map(),
			"emptyList": new Map([]),
			"hex": Uint8Array.fromHex("0aff"),
			"base64": Uint8Array.fromBase64("AAH/"),
			"unpadded": Uint8Array.fromBase64("AAE"),
			"list": new Uint8Array([1, 2, 255]),
			"big": 42n,
			"negative": -42n,
			"gone": undefined
		}]`) as Record<string, unknown>[];
		expect(record.date).toEqual(new Date('2026-01-02T03:04:05.678Z'));
		expect(record.fromMillis).toEqual(new Date(0));
		expect(Number.isNaN((record.invalid as Date).getTime())).toBe(true);
		expect(record.map).toEqual(new Map<unknown, unknown>([[1, 'a'], ['k', new Map()]]));
		expect(record.empty).toEqual(new Map());
		expect(record.emptyList).toEqual(new Map());
		expect(record.hex).toEqual(new Uint8Array([10, 255]));
		expect(record.base64).toEqual(new Uint8Array([0, 1, 255]));
		expect(record.unpadded).toEqual(new Uint8Array([0, 1]));
		expect(record.list).toEqual(new Uint8Array([1, 2, 255]));
		expect(record.big).toBe(42n);
		expect(record.negative).toBe(-42n);
		expect(Object.hasOwn(record, 'gone')).toBe(true);
		expect(record.gone).toBeUndefined();
	});

	it('accepts a lone record, as the JSON editor did', () => {
		expect(parse('{"id": 1}')).toEqual({ id: 1 });
	});

	it('keeps an attribute named like an Object.prototype member as an own property', () => {
		const record = parse('{"constructor": 1, "toString": "x", "hasOwnProperty": null}') as Record<string, unknown>;
		expect(Object.hasOwn(record, 'constructor')).toBe(true);
		expect(record.constructor).toBe(1);
		expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
	});

	it('refuses __proto__, which Harper refuses too', () => {
		expect(parseError('{"id": 1, "__proto__": {"polluted": true}}').message).toMatch(/__proto__/);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it('refuses NaN and Infinity, which Harper would store as null', () => {
		for (const text of ['{"n": NaN}', '{"n": Infinity}', '{"n": -Infinity}']) {
			expect(parseError(text).message).toMatch(/stores .*Infinity|stores NaN/);
		}
	});

	it('refuses a number too large to store, which would become Infinity and then null', () => {
		expect(parseError('{"n": 1e309}').message).toMatch(/Too large for a number/);
		expect(parseError('{"n": -1e309}').message).toMatch(/Too large for a number/);
		expect(parse('{"n": 1e308}')).toEqual({ n: 1e308 });
	});

	it('refuses a BigInt the browser cannot hold, rather than throwing', () => {
		vi.stubGlobal('BigInt', () => {
			throw new RangeError('Maximum BigInt size exceeded');
		});
		try {
			expect(parseError('{"n": 123n}')).toEqual({
				message: 'Too large for a BigInt in this browser',
				location: { lineNumber: 1, column: 7 },
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('refuses a millisecond count outside the range a Date can hold', () => {
		expect(parseError('{"when": new Date(1700000000000000000)}').message).toMatch(/Out of range for a date/);
		expect(parse('{"when": new Date(8640000000000000)}')).toEqual({ when: new Date(8640000000000000) });
	});

	it('refuses an unpaired surrogate, which CBOR would carry as U+FFFD', () => {
		for (
			const text of ['{"a": "\\ud800"}', '{"a": "x\\udc00"}', '{"\\ud800": 1}', '{"m": new Map([["\\ud800", 1]])}']
		) {
			expect(parseError(text).message, text).toMatch(/Unpaired surrogate/);
		}
		expect(parse('{"a": "\\ud83d\\ude00", "b": "😀"}')).toEqual({ a: '😀', b: '😀' });
	});

	it('finds an unpaired surrogate without String.prototype.isWellFormed, which older browsers lack', () => {
		const native = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed');
		delete (String.prototype as { isWellFormed?: unknown }).isWellFormed;
		try {
			expect('isWellFormed' in String.prototype).toBe(false);
			for (
				const text of ['"\\ud800"', '"x\\udc00"', '"\\udc00x"', '"\\ud83d\\ude00\\udc00"', '"\\ud800\\ud800\\udc00"']
			) {
				expect(parseError(`{"a": ${text}}`).message, text).toMatch(/Unpaired surrogate/);
			}
			expect(parse('{"a": "\\ud83d\\ude00x\\ud83d\\ude00"}')).toEqual({ a: '😀x😀' });
			expect(formatRecordLiteralForViewing({ a: 'x\ud800' }).unrepresentable).toMatch(/unpaired surrogate/);
		} finally {
			Object.defineProperty(String.prototype, 'isWellFormed', native!);
		}
	});

	it('refuses a date with a field out of range, which V8 would read leniently or roll into the next month', () => {
		for (
			const text of [
				'0012-13-02',
				'2026-00-10',
				'2026-02-31',
				'2026-04-31',
				'2026-02-29',
				'1900-02-29',
				'2026-01-02T24:00Z',
				'2026-01-02T03:60Z',
				'2026-01-02T03:04:05+24:00',
			]
		) {
			expect(parseError(`{"when": new Date("${text}")}`).message, text).toMatch(/ISO 8601/);
		}
		expect(parse('{"a": new Date("2024-02-29"), "b": new Date("2000-02-29"), "c": new Date("2026-12-31T23:59:59Z")}'))
			.toEqual({
				a: new Date(Date.UTC(2024, 1, 29)),
				b: new Date(Date.UTC(2000, 1, 29)),
				c: new Date(Date.UTC(2026, 11, 31, 23, 59, 59)),
			});
	});

	it('refuses a date string whose instant would depend on the browser time zone', () => {
		for (const text of ['2026-01-02T03:04:05.678', '2026-01-02T03:04']) {
			expect(parseError(`{"when": new Date("${text}")}`).message, text).toMatch(/time zone/);
		}
		expect(parseError('{"when": new Date("Jan 2 2026")}').message).toMatch(/ISO 8601/);
		// The spec forbids year -000000, so V8 reads it with its legacy, zone-dependent parser.
		expect(parseError('{"when": new Date("-000000-01-02")}').message).toMatch(/ISO 8601/);
		expect(parse('{"when": new Date("-000001-01-01T00:00:00.000Z")}')).toEqual({
			when: new Date('-000001-01-01T00:00:00.000Z'),
		});
		expect(parse(`{
			"dateOnly": new Date("2026-01-02"),
			"offset": new Date("2026-01-02T05:04:05+02:00"),
			"extended": new Date("+275760-09-13T00:00:00.000Z")
		}`)).toEqual({
			dateOnly: new Date(Date.UTC(2026, 0, 2)),
			offset: new Date('2026-01-02T03:04:05Z'),
			extended: new Date(8640000000000000),
		});
	});

	it('reads plain and escaped strings alike, and still refuses a raw control character', () => {
		expect(parse('{"a": "plain", "b": "tab\\tquote\\"", "c": "\\u00e9"}')).toEqual({
			a: 'plain',
			b: 'tab\tquote"',
			c: 'é',
		});
		expect(parseError('{"a": "line\nbreak"}').message).toMatch(/control characters/);
	});

	it('reads hex in either case', () => {
		expect(parse('{"b": Uint8Array.fromHex("0aFf9C")}')).toEqual({ b: new Uint8Array([0x0a, 0xff, 0x9c]) });
	});

	it('only accepts undefined as a top-level attribute value, where Harper keeps it', () => {
		expect(parseError('{"a": {"b": undefined}}').message).toMatch(/top-level attribute/);
		expect(parseError('{"a": [undefined]}').message).toMatch(/top-level attribute/);
		expect(parseError('[undefined]').message).toMatch(/top-level attribute/);
		expect(parse('[{"a": undefined}]')).toEqual([{ a: undefined }]);
	});

	it('never evaluates anything', () => {
		for (const text of ['{"a": alert(1)}', '{"a": new Function("x")}', '{"a": globalThis}', '{"a": `x`}']) {
			expect(tryParseRecordLiteral(text).ok).toBe(false);
		}
	});

	it('rejects malformed literals with a location', () => {
		const cases: [string, RegExp][] = [
			['{"a": 1.5n}', /whole number/],
			['{"a": 1e3n}', /whole number/],
			['{"a": new Date("not a date")}', /ISO 8601/],
			['{"a": new Date(5n)}', /BigInt/],
			['{"a": new Set([1])}', /Only new Date/],
			['{"a": new Map([[1]])}', /\[key, value\]/],
			['{"a": new Map({})}', /\[key, value\]/],
			['{"a": Uint8Array.fromHex("abc")}', /hex/],
			['{"a": Uint8Array.fromHex("zz")}', /hex/],
			['{"a": Uint8Array.fromBase64("A")}', /base64/],
			['{"a": Uint8Array.fromBase64("!!")}', /base64/],
			['{"a": Uint8Array.from([1])}', /fromHex/],
			['{"a": new Uint8Array([256])}', /0 to 255/],
			['{"a": new Uint8Array([1.5])}', /0 to 255/],
			['{"a": newDate(1)}', /Unexpected/],
			['{a: 1}', /double-quoted/],
			['{"a": 1,}', /double-quoted/],
			['{"a": 1} x', /after the record/],
			['{"a": "unterminated}', /Unterminated/],
		];
		for (const [text, message] of cases) {
			const error = parseError(text);
			expect(error.message, text).toMatch(message);
			expect(error.location, text).toBeDefined();
		}
	});

	it('points the location at the offending line', () => {
		const error = parseError('[\n    {\n        "a": 1,\n        "b": new Date("nope")\n    }\n]');
		expect(error.location).toEqual({ lineNumber: 4, column: 23 });
	});

	it('rejects excessive nesting instead of overflowing the stack', () => {
		const deep = `{"a": ${'['.repeat(MAX_RECORD_DEPTH + 5)}${']'.repeat(MAX_RECORD_DEPTH + 5)}}`;
		expect(parseError(deep).message).toMatch(/nested/);
	});

	it('names an emptied editor and a non-record value', () => {
		expect(parseError('   ').message).toMatch(/empty/);
		expect(parseError('42n').message).toMatch(/has to be a JSON object/);
		expect(parseError('[{"a": 1}, new Date(0)]').message).toMatch(/Item 2/);
	});
});
