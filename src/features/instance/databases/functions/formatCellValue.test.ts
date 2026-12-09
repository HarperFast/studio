import { describe, expect, it } from 'vitest';
import { formatCellValue } from './formatCellValue';

// One record as Harper 5.4.3 listed it both ways (search_by_value, get_attributes ['*']).
const harperJson = JSON.parse(
	'{"id":1,"d":"2026-12-08T01:02:03.456Z","bin":{"type":"Buffer","data":[1,2,255]},"m":{},"nested":{"a":[1,2],"b":3},'
		+ '"big":1152921504606846976,"unsafe":9007199254740993,"dbl":18014398509481984,"nan":null,"inf":null,'
		+ '"vec":[0.1,0.2],"s":"x","set":[1],"v":null}',
) as Record<string, unknown>;
const harperCbor: Record<string, unknown> = {
	id: 1,
	d: new Date('2026-12-08T01:02:03.456Z'),
	bin: new Uint8Array([1, 2, 255]),
	m: new Map([['k', 1]]),
	nested: { a: [1, 2], b: 3n },
	big: 2n ** 60n,
	unsafe: 2n ** 53n + 1n,
	dbl: 2 ** 54,
	nan: Number.NaN,
	inf: Number.POSITIVE_INFINITY,
	vec: [0.1, 0.2],
	s: 'x',
	set: [1],
	v: null,
};

describe('formatCellValue', () => {
	it.each(Object.keys(harperJson).filter((attribute) => !['unsafe', 'm'].includes(attribute)))(
		'shows %s from a CBOR row as it showed from the JSON row',
		(attribute) => {
			expect(formatCellValue(harperCbor[attribute])).toBe(formatCellValue(harperJson[attribute]));
		},
	);

	it('shows the digits JSON rounded away', () => {
		expect(formatCellValue(harperJson.unsafe)).toBe('9007199254740992');
		expect(formatCellValue(harperCbor.unsafe)).toBe('9007199254740993');
		expect(formatCellValue({ id: -(2n ** 70n), tags: ['a'] })).toBe('{"id":-1180591620717411303424,"tags":["a"]}');
	});

	it('shows a whole-number double past 2^53 as the value it holds, not its shortest text', () => {
		expect(formatCellValue(2 ** 55)).toBe('36028797018963968');
		expect(formatCellValue([-(2 ** 55)])).toBe('[-36028797018963968]');
		expect(formatCellValue(2 ** 70)).toBe(String(2 ** 70));
		expect(formatCellValue(0.1)).toBe('0.1');
	});

	it('shows the entries of a Map, which JSON wrote as {}', () => {
		expect(formatCellValue(harperJson.m)).toBe('{}');
		expect(formatCellValue(harperCbor.m)).toBe('{"k":1}');
		expect(formatCellValue({ m: new Map<unknown, unknown>([[1, 2n]]) })).toBe('{"m":{"1":2}}');
		const unprintable = Object.assign(Object.create(null) as object, { a: 1 });
		expect(formatCellValue(new Map<unknown, unknown>([[unprintable, 'x'], [Symbol('s'), 'y']]))).toBe(
			'{"{\\"a\\":1}":"x","…":"y"}',
		);
	});

	it('writes values the way JSON.stringify does', () => {
		const value = { s: 'say "hi"', b: false, gone: undefined, fn: () => 1, list: [undefined, Number.NaN] };
		expect(formatCellValue(value)).toBe(JSON.stringify(value));
		expect(formatCellValue(false)).toBe('false');
		expect(formatCellValue(new Date(Number.NaN))).toBeNull();
	});

	it('summarizes a long list of numbers', () => {
		expect(formatCellValue([0.9, 0.1, 0, 0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7])).toBe('10 numbers: [0.9, 0.1, 0, …]');
	});

	it('never throws on a value it cannot write out', () => {
		const cyclic: Record<string, unknown> = { name: 'loop' };
		cyclic.self = cyclic;
		let deep: unknown = 'bottom';
		for (let depth = 0; depth < 200; depth++) {
			deep = [deep];
		}
		const refusing = {
			toJSON: () => {
				throw new Error('no');
			},
		};

		expect(formatCellValue(cyclic)).toBe('{"name":"loop","self":"…"}');
		expect(formatCellValue(deep)).toContain('"…"');
		expect(formatCellValue({ value: refusing })).toBe('{"value":"…"}');
	});

	it('shows a shared reference that is not a cycle in full', () => {
		const shared = { n: 1 };
		expect(formatCellValue([shared, shared])).toBe('[{"n":1},{"n":1}]');
	});
});
