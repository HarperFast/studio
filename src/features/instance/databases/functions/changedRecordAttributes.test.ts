import { describe, expect, it } from 'vitest';
import { changedRecordAttributes, containsNonJsonValue, recordValuesEqual } from './changedRecordAttributes';

describe('changedRecordAttributes', () => {
	const stored = {
		id: 'o1',
		name: 'Ada',
		lookup: new Map([['k', 1]]),
		when: new Date('2026-01-02T03:04:05.678Z'),
		bytes: new Uint8Array([1, 2]),
		big: 12345678901234567890n,
	};

	it('sends the key and only the attribute that changed', () => {
		const edited = { ...stored, name: 'Grace', lookup: new Map([['k', 1]]), when: new Date(stored.when) };
		expect(changedRecordAttributes([stored], [edited], 'id')).toEqual([
			{ record: { id: 'o1', name: 'Grace' }, changed: ['name'] },
		]);
	});

	it('sends nothing for an edit that ends where it started', () => {
		const edited = {
			...stored,
			lookup: new Map([['k', 1]]),
			when: new Date(stored.when),
			bytes: new Uint8Array([1, 2]),
			big: 12345678901234567890n,
		};
		expect(changedRecordAttributes([stored], [edited], 'id')).toEqual([]);
	});

	it('sends a whole top-level attribute when something inside it changed', () => {
		const edited = { ...stored, lookup: new Map([['k', 2]]) };
		expect(changedRecordAttributes([stored], [edited], 'id')).toEqual([
			{ record: { id: 'o1', lookup: new Map([['k', 2]]) }, changed: ['lookup'] },
		]);
	});

	it('counts an added attribute as a change', () => {
		expect(changedRecordAttributes([{ id: 1 }], [{ id: 1, added: null }], 'id')).toEqual([
			{ record: { id: 1, added: null }, changed: ['added'] },
		]);
	});

	it('treats a stored undefined and an attribute set to undefined as unchanged, but not as absent', () => {
		expect(changedRecordAttributes([{ id: 1, gone: undefined }], [{ id: 1, gone: undefined }], 'id')).toEqual([]);
		expect(changedRecordAttributes([{ id: 1 }], [{ id: 1, gone: undefined }], 'id')).toEqual([
			{ record: { id: 1, gone: undefined }, changed: ['gone'] },
		]);
	});

	it('pairs records by key, so a batch only sends the records that changed', () => {
		const changes = changedRecordAttributes(
			[{ id: 1, a: 1 }, { id: 2, a: 1 }],
			[{ id: 2, a: 2 }, { id: 1, a: 1 }],
			'id',
		);
		expect(changes).toEqual([{ record: { id: 2, a: 2 }, changed: ['a'] }]);
	});

	it('sends a record with no stored counterpart whole, so the write reports it as skipped', () => {
		expect(changedRecordAttributes([{ id: 1, a: 1 }], [{ id: 9, a: 1 }], 'id')).toEqual([
			{ record: { id: 9, a: 1 }, changed: ['a'] },
		]);
	});

	it('finds an attribute named for an Object.prototype member', () => {
		expect(changedRecordAttributes([{ id: 1 }], [{ id: 1, constructor: 1 }], 'id')).toEqual([
			{ record: { id: 1, constructor: 1 }, changed: ['constructor'] },
		]);
	});
});

describe('recordValuesEqual', () => {
	it('compares each literal type by value', () => {
		expect(recordValuesEqual(new Date(5), new Date(5))).toBe(true);
		expect(recordValuesEqual(new Date(NaN), new Date(NaN))).toBe(true);
		expect(recordValuesEqual(new Date(5), new Date(6))).toBe(false);
		expect(recordValuesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
		expect(recordValuesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
		expect(recordValuesEqual(new Uint8Array([1]), new Uint8Array([1, 0]))).toBe(false);
		expect(recordValuesEqual(5n, 5n)).toBe(true);
		expect(recordValuesEqual(5n, 5)).toBe(false);
		expect(recordValuesEqual(0, -0)).toBe(true);
	});

	it('compares Map entries pairwise, by structure, in order', () => {
		const key = () => new Date(0);
		expect(recordValuesEqual(new Map([[key(), { a: 1 }]]), new Map([[key(), { a: 1 }]]))).toBe(true);
		expect(recordValuesEqual(new Map([[1, 'a'], [2, 'b']]), new Map([[2, 'b'], [1, 'a']]))).toBe(false);
		expect(recordValuesEqual(new Map([[1, 'a']]), new Map([[1, 'a'], [2, 'b']]))).toBe(false);
	});

	it('never equates different types that share a shape', () => {
		expect(recordValuesEqual(new Map(), {})).toBe(false);
		expect(recordValuesEqual([], {})).toBe(false);
		expect(recordValuesEqual(new Uint8Array([1]), [1])).toBe(false);
		expect(recordValuesEqual(new Date(0), {})).toBe(false);
		expect(recordValuesEqual(null, {})).toBe(false);
		expect(recordValuesEqual(undefined, null)).toBe(false);
	});

	it('ignores object key order but not missing keys', () => {
		expect(recordValuesEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
		expect(recordValuesEqual({ a: undefined }, { b: undefined })).toBe(false);
		expect(recordValuesEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
	});
});

describe('containsNonJsonValue', () => {
	it('finds a non-JSON value at any depth', () => {
		expect(containsNonJsonValue({ a: [1, 'x', null, { b: true }] })).toBe(false);
		for (
			const value of [
				new Date(0),
				new Map(),
				new Uint8Array(),
				1n,
				undefined,
				NaN,
				{ deep: [{ deeper: new Map() }] },
				[1, 2n],
				{ gone: undefined },
			]
		) {
			expect(containsNonJsonValue(value)).toBe(true);
		}
	});
});
