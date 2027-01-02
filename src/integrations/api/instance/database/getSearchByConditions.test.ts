import type { InstanceAttribute } from '@/integrations/api/api.patch';
import { registerConnectionGeneration } from '@/integrations/api/connectionGeneration';
import {
	castFilterValue,
	getSearchByConditions,
	getSearchByConditionsOptions,
	getSearchByConditionsPage,
	parseComparator,
	type SearchFilter,
	searchFiltersIdentity,
	translateColumnFilterToSearchCondition,
	translateColumnFilterToSearchConditions,
} from '@/integrations/api/instance/database/getSearchByConditions';
import { translateKnownBooleanTypedValue } from '@/lib/boolean/translateKnownBooleanTypedValue';
import { fakeHarperClient } from '@/test/fakeHarperClient';
import type { AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';

describe('parseComparator', () => {
	it('understand greater than equal', () => {
		expect(parseComparator('>= 10')).toEqual({
			comparator: 'greater_than_equal',
			value: '10',
		});
		expect(parseComparator('gte 10')).toEqual({
			comparator: 'greater_than_equal',
			value: '10',
		});
		expect(parseComparator('gte=10')).toEqual({
			comparator: 'greater_than_equal',
			value: '10',
		});
	});

	it('supports dates', () => {
		expect(parseComparator('>= 2025-10-01')).toEqual({
			comparator: 'greater_than_equal',
			value: '2025-10-01',
		});
	});

	it('supports full ISO timestamps with T and Z', () => {
		// The regex matches against the lowered string, so the T/Z chars in the
		// value class must also be lowercase — otherwise full ISO datetimes
		// silently fall through to equals.
		expect(parseComparator('>= 2025-10-01T12:00:00Z')).toEqual({
			comparator: 'greater_than_equal',
			value: '2025-10-01t12:00:00z',
		});
		expect(parseComparator('< 2025-10-01T12:00:00Z')).toEqual({
			comparator: 'less_than',
			value: '2025-10-01t12:00:00z',
		});
	});

	it('tolerates a trailing space after the value', () => {
		// Filters typed by hand sometimes have an accidental trailing space
		// (e.g. "> 1 "). It should still parse cleanly, not throw downstream.
		expect(parseComparator('> 1 ')).toEqual({
			comparator: 'greater_than',
			value: '1',
		});
		expect(parseComparator('>=10 ')).toEqual({
			comparator: 'greater_than_equal',
			value: '10',
		});
	});

	it('falls back to equals with pure numbers', () => {
		expect(parseComparator('2025')).toEqual({
			comparator: 'equals',
			value: '2025',
		});
	});

	it('requires a separator after alphabetic operators to avoid ambiguity', () => {
		// "LT1" looks like it could be the literal value "LT1" — a letter operator
		// only counts as a comparator if it's followed by a space or underscore.
		expect(parseComparator('LT1')).toEqual({
			comparator: 'equals',
			value: 'LT1',
		});
		expect(parseComparator('gt5')).toEqual({
			comparator: 'equals',
			value: 'gt5',
		});
		expect(parseComparator('greaterthan10')).toEqual({
			comparator: 'equals',
			value: 'greaterthan10',
		});

		// With a space it's unambiguous, so the operator parses.
		expect(parseComparator('lt 1')).toEqual({
			comparator: 'less_than',
			value: '1',
		});
		expect(parseComparator('LT 1')).toEqual({
			comparator: 'less_than',
			value: '1',
		});
		expect(parseComparator('gt 5')).toEqual({
			comparator: 'greater_than',
			value: '5',
		});
		expect(parseComparator('lt_1')).toEqual({
			comparator: 'less_than',
			value: '1',
		});
	});

	it('does not require a separator for symbolic operators', () => {
		// Symbols like < and >= are unambiguous, so no space needed.
		expect(parseComparator('<1')).toEqual({
			comparator: 'less_than',
			value: '1',
		});
		expect(parseComparator('< 1')).toEqual({
			comparator: 'less_than',
			value: '1',
		});
		expect(parseComparator('>=10')).toEqual({
			comparator: 'greater_than_equal',
			value: '10',
		});
		expect(parseComparator('>1')).toEqual({
			comparator: 'greater_than',
			value: '1',
		});
		expect(parseComparator('<=3.14')).toEqual({
			comparator: 'less_than_equal',
			value: '3.14',
		});
	});

	it('can compare strings', () => {
		expect(parseComparator('!= foo')).toEqual({
			comparator: 'ne',
			value: 'foo',
		});
		expect(parseComparator('=== foo')).toEqual({
			comparator: 'equals',
			value: 'foo',
		});
		expect(parseComparator('foo*')).toEqual({
			comparator: 'starts_with',
			value: 'foo',
		});
	});

	// The same wildcard positions Harper's search_by_value reads (`ResourceBridge.searchByValue`).
	it('reads a leading * as ends-with and one at each end as contains', () => {
		expect(parseComparator('*hn')).toEqual({ comparator: 'ends_with', value: 'hn' });
		expect(parseComparator('*oh*')).toEqual({ comparator: 'contains', value: 'oh' });
		expect(parseComparator('*Jo Hn*')).toEqual({ comparator: 'contains', value: 'Jo Hn' });
		expect(parseComparator('**')).toEqual({ comparator: 'contains', value: '' });
	});

	it('keeps a lone * matching everything, and an exact match literal', () => {
		expect(parseComparator('*')).toEqual({ comparator: 'starts_with', value: '' });
		expect(parseComparator('== *hn')).toEqual({ comparator: 'eq', value: '*hn' });
		expect(parseComparator('!= *hn')).toEqual({ comparator: 'ne', value: '*hn' });
	});

	it('can compare booleans', () => {
		expect(parseComparator('!= bet')).toEqual({
			comparator: 'ne',
			value: 'bet',
		});
		expect(parseComparator('=== ok')).toEqual({
			comparator: 'equals',
			value: 'ok',
		});
		expect(parseComparator('!== nope')).toEqual({
			comparator: 'not_equal',
			value: 'nope',
		});
	});
});

describe('translateBooleanValue', () => {
	it('recognizes truthy variants (case-insensitive)', () => {
		const truthy = ['true', 'Yes', 'OK', 'Yup', '1', 'Si', 'bet', 'TrU'];
		for (const v of truthy) {
			expect(translateKnownBooleanTypedValue(v)).toBe(true);
		}
	});
	it('returns false for non-matching values', () => {
		const falsy = ['false', 'no', '0', 'nah', 'maybe', 'foo', '', 'truth'];
		for (const v of falsy) {
			expect(translateKnownBooleanTypedValue(v)).toBe(false);
		}
	});
});

describe('translateColumnFilterToSearchCondition', () => {
	it('handles String attribute with anchors', () => {
		expect(
			translateColumnFilterToSearchCondition('name', 'foo', attr('String')),
		).toEqual({
			search_attribute: 'name',
			search_type: 'equals',
			search_value: 'foo',
		});

		expect(
			translateColumnFilterToSearchCondition('name', 'bar*', attr('String')),
		).toEqual({
			search_attribute: 'name',
			search_type: 'starts_with',
			search_value: 'bar',
		});

		expect(
			translateColumnFilterToSearchCondition('name', 'baz', attr('String')),
		).toEqual({
			search_attribute: 'name',
			search_type: 'equals',
			search_value: 'baz',
		});
	});

	it('forces equals for ID when no anchors', () => {
		expect(
			translateColumnFilterToSearchCondition('id', 'abc123', attr('ID')),
		).toEqual({
			search_attribute: 'id',
			search_type: 'equals',
			search_value: 'abc123',
		});
	});

	it('parses numeric types and comparators', () => {
		expect(
			translateColumnFilterToSearchConditions('age', '> 1 & < 10', attr('Int')),
		).toEqual([
			{
				search_attribute: 'age',
				search_type: 'greater_than',
				search_value: 1,
			},
			{
				search_attribute: 'age',
				search_type: 'less_than',
				search_value: 10,
			},
		]);

		expect(
			translateColumnFilterToSearchCondition('age', '>=10', attr('Int')),
		).toEqual({
			search_attribute: 'age',
			search_type: 'greater_than_equal',
			search_value: 10,
		});

		expect(
			translateColumnFilterToSearchCondition('score', '<=3.14', attr('Float')),
		).toEqual({
			search_attribute: 'score',
			search_type: 'less_than_equal',
			search_value: 3.14,
		});

		expect(() => translateColumnFilterToSearchCondition('score', '<= pi', attr('Float'))).toThrowError();

		// No comparator defaults to equals
		expect(
			translateColumnFilterToSearchCondition('count', '42', attr('Int')),
		).toEqual({
			search_attribute: 'count',
			search_type: 'equals',
			search_value: 42,
		});
	});

	it('strips off redundant names', () => {
		expect(
			translateColumnFilterToSearchConditions('age', 'age > 1 & age < 10', attr('Int')),
		).toEqual([
			{
				search_attribute: 'age',
				search_type: 'greater_than',
				search_value: 1,
			},
			{
				search_attribute: 'age',
				search_type: 'less_than',
				search_value: 10,
			},
		]);
	});

	it('parses booleans with accepted truthy values', () => {
		expect(
			translateColumnFilterToSearchCondition('active', 'Yes', attr('Boolean')),
		).toEqual({
			search_attribute: 'active',
			search_type: 'equals',
			search_value: true,
		});

		expect(
			translateColumnFilterToSearchCondition('active', 'no', attr('Boolean')),
		).toEqual({
			search_attribute: 'active',
			search_type: 'equals',
			search_value: false,
		});

		expect(
			translateColumnFilterToSearchCondition('active', '=== bet', attr('Boolean')),
		).toEqual({
			search_attribute: 'active',
			search_type: 'equals',
			search_value: true,
		});
	});

	it('allows date comparisons', () => {
		expect(
			translateColumnFilterToSearchCondition('active', '>= 2025-01-10', attr('Date')),
		).toEqual({
			search_attribute: 'active',
			search_type: 'greater_than_equal',
			search_value: '2025-01-10T00:00:00.000Z',
		});

		expect(
			translateColumnFilterToSearchCondition('active', '!= 2025-01-10', attr('Date')),
		).toEqual({
			search_attribute: 'active',
			search_type: 'ne',
			search_value: '2025-01-10T00:00:00.000Z',
		});
	});

	it('sends a guessed value as the JSON Harper would compare', () => {
		expect(translateColumnFilterToSearchCondition('misc', '2026-01-31T00:00:00Z', attr('Any'))).toEqual({
			search_attribute: 'misc',
			search_type: 'equals',
			search_value: '2026-01-31T00:00:00.000Z',
		});
		expect(translateColumnFilterToSearchCondition('misc', '2026-13-01T00:00Z', attr('Any')).search_value).toBe(
			'2026-13-01T00:00Z',
		);
		expect(translateColumnFilterToSearchCondition('misc', 'NaN', attr('Any')).search_value).toBe('NaN');
		expect(translateColumnFilterToSearchCondition('misc', '-Infinity', undefined).search_value).toBe('-Infinity');
		expect(() => translateColumnFilterToSearchCondition('misc', 'Infinity', attr('Float'))).toThrow(
			/^Infinity does not appear to be a valid number\.$/,
		);
	});

	it('falls back to equals for unknown or undefined attribute types', () => {
		expect(
			translateColumnFilterToSearchCondition('misc', 'value', attr('Bytes')),
		).toEqual({
			search_attribute: 'misc',
			search_type: 'equals',
			search_value: 'value',
		});

		expect(
			translateColumnFilterToSearchCondition('misc', 'value', undefined),
		).toEqual({
			search_attribute: 'misc',
			search_type: 'equals',
			search_value: 'value',
		});
	});

	function attr(type?: InstanceAttribute['type']): InstanceAttribute {
		return { attribute: 'col', type };
	}
});

describe('translateColumnFilterToSearchCondition for relationship columns', () => {
	const relationshipInfo = {
		relatedTableName: 'RelProduct',
		relatedPrimaryKey: 'id',
		relatedAttributes: [
			{ attribute: 'id', type: 'ID' },
			{ attribute: 'name', type: 'String' },
			{ attribute: 'rating', type: 'Int' },
		],
		isToMany: false,
		resolvable: true,
	};

	it('translates ".subProperty value" into a join path condition', () => {
		expect(
			translateColumnFilterToSearchCondition('product', '.name Anvil', undefined, relationshipInfo),
		).toEqual({
			search_attribute: ['product', 'name'],
			search_type: 'equals',
			search_value: 'Anvil',
		});
	});

	it('casts the value by the sub-property type and honors comparators', () => {
		expect(
			translateColumnFilterToSearchCondition('product', '.rating >= 4', undefined, relationshipInfo),
		).toEqual({
			search_attribute: ['product', 'rating'],
			search_type: 'greater_than_equal',
			search_value: 4,
		});
	});

	it('supports starts_with on sub-properties', () => {
		expect(
			translateColumnFilterToSearchCondition('product', '.name Anv*', undefined, relationshipInfo),
		).toEqual({
			search_attribute: ['product', 'name'],
			search_type: 'starts_with',
			search_value: 'Anv',
		});
	});

	it('strips a redundant leading column name (product.name value)', () => {
		expect(
			translateColumnFilterToSearchCondition('product', 'product.name Anvil', undefined, relationshipInfo),
		).toEqual({
			search_attribute: ['product', 'name'],
			search_type: 'equals',
			search_value: 'Anvil',
		});
	});

	it('auto-casts unknown sub-properties', () => {
		expect(
			translateColumnFilterToSearchCondition('product', '.custom 42', undefined, relationshipInfo),
		).toEqual({
			search_attribute: ['product', 'custom'],
			search_type: 'equals',
			search_value: 42,
		});
	});

	it('requires a sub-property prefix', () => {
		expect(() => translateColumnFilterToSearchCondition('product', 'Anvil', undefined, relationshipInfo))
			.toThrowError(/\.id value/);
	});

	it('splits multiple conditions with & like plain columns', () => {
		expect(
			translateColumnFilterToSearchConditions('product', '.rating >= 4 & .rating < 9', undefined, relationshipInfo),
		).toEqual([
			{ search_attribute: ['product', 'rating'], search_type: 'greater_than_equal', search_value: 4 },
			{ search_attribute: ['product', 'rating'], search_type: 'less_than', search_value: 9 },
		]);
	});

	it('queries the local foreign key directly when filtering by the related primary key', () => {
		// With a known stored foreign key, filtering `product` by its id resolves to the FK column
		// (indexed, and works on servers whose ops API cannot execute relationship joins) rather
		// than the `[relationship, subProperty]` join path.
		const withForeignKey = { ...relationshipInfo, foreignKeyAttribute: 'productId' };
		expect(
			translateColumnFilterToSearchCondition('product', '.id p1', undefined, withForeignKey),
		).toEqual({
			search_attribute: 'productId',
			search_type: 'equals',
			search_value: 'p1',
		});
	});

	it('still joins for non-primary-key sub-properties even when the foreign key is known', () => {
		const withForeignKey = { ...relationshipInfo, foreignKeyAttribute: 'productId' };
		expect(
			translateColumnFilterToSearchCondition('product', '.name Anvil', undefined, withForeignKey),
		).toEqual({
			search_attribute: ['product', 'name'],
			search_type: 'equals',
			search_value: 'Anvil',
		});
	});
});

describe('getSearchByConditionsPage', () => {
	function clientAnswering(rows: Record<string, unknown>[]) {
		const post = vi.fn(async () => ({ data: rows, status: 200 }));
		return { post, instanceClient: { post } as unknown as AxiosInstance };
	}
	const params = {
		entityId: 'instance-1',
		databaseName: 'data',
		tableName: 'pets',
		conditions: [{ search_attribute: 'kind', search_type: 'equals' as const, search_value: 'cat' }],
		sort: { attribute: 'id', descending: false },
		pageIndex: 2,
		pageSize: 20,
		onlyIfCached: false,
	};
	const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: index }));

	it("asks for one record past the page, at the page's own offset", async () => {
		const { post, instanceClient } = clientAnswering([]);
		await getSearchByConditionsPage({ ...params, instanceClient });
		expect(post).toHaveBeenCalledWith('/', expect.objectContaining({ offset: 40, limit: 21 }), expect.anything());
	});

	it('reports a next page when the extra record came back, without showing it', async () => {
		const { instanceClient } = clientAnswering(rows(21));
		const page = await getSearchByConditionsPage({ ...params, instanceClient });
		expect(page.data).toEqual(rows(20));
		expect(page.hasNextPage).toBe(true);
	});

	it('reports no next page for an exactly full last page', async () => {
		const { instanceClient } = clientAnswering(rows(20));
		const page = await getSearchByConditionsPage({ ...params, instanceClient });
		expect(page.data).toHaveLength(20);
		expect(page.hasNextPage).toBe(false);
	});
});

describe('getSearchByConditionsPage over CBOR', () => {
	const params = {
		entityId: 'instance-1',
		databaseName: 'data',
		tableName: 'pets',
		conditions: [{ search_attribute: 'kind', search_type: 'equals' as const, search_value: 'cat' }],
		sort: { attribute: 'id', descending: false },
		pageIndex: 0,
		pageSize: 1,
		onlyIfCached: false,
	};

	it('reads exact keys and labels the page with its encoding', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [{ id: 2n ** 54n }, { id: 2n ** 54n + 1n }] }));

		const page = await getSearchByConditionsPage({ ...params, instanceClient: client, encoding: 'cbor' });

		expect(page).toEqual({ data: [{ id: 2n ** 54n }], hasNextPage: true, encoding: 'cbor' });
		expect(requests[0]).toEqual({ cbor: true, body: expect.objectContaining({ operation: 'search_by_conditions' }) });
	});

	it('labels a JSON page as JSON', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [] }));

		await expect(getSearchByConditionsPage({ ...params, instanceClient: client })).resolves.toMatchObject({
			encoding: 'json',
		});
		expect(requests[0].cbor).toBe(false);
	});

	it('reads a page again as JSON, and labels it so, when Harper fails to write it as CBOR', async () => {
		const { client, requests } = fakeHarperClient(() =>
			requests.length === 1
				? { status: 500, body: { error: 'Iterable/blob should be serialized as iterator' } }
				: { body: [{ id: 'a' }] }
		);

		await expect(getSearchByConditionsPage({ ...params, instanceClient: client, encoding: 'cbor' })).resolves.toEqual({
			data: [{ id: 'a' }],
			hasNextPage: false,
			encoding: 'json',
		});
		expect(requests.map(({ cbor }) => cbor)).toEqual([true, false]);
	});

	// What Harper 5.4.3 does with a filtered CBOR read of a record holding a Blob.
	it('reads a page again as JSON when Harper drops the connection mid-answer', async () => {
		const { client, requests } = fakeHarperClient((_request, cbor) => cbor ? { drop: true, body: null } : { body: [] });

		await expect(getSearchByConditionsPage({ ...params, instanceClient: client, encoding: 'cbor' })).resolves
			.toMatchObject({ encoding: 'json' });
		expect(requests.map(({ cbor }) => cbor)).toEqual([true, false]);
	});

	it('does not read a page again on a connection made after the CBOR read failed', async () => {
		let generation = 1;
		const { client, requests } = fakeHarperClient(() => {
			generation += 1;
			return { drop: true, body: null };
		});
		registerConnectionGeneration(client, () => generation);

		await expect(getSearchByConditionsPage({ ...params, instanceClient: client, encoding: 'cbor' })).rejects.toThrow(
			'Network Error',
		);
		expect(requests).toHaveLength(1);
	});

	it('puts the encoding in the query key', () => {
		const { client } = fakeHarperClient(() => ({ body: [] }));
		const options = { ...params, enabled: true, instanceClient: client };

		expect(getSearchByConditionsOptions({ ...options, encoding: 'cbor' }).queryKey.at(-1)).toBe('cbor');
		expect(getSearchByConditionsOptions(options).queryKey.at(-1)).toBe('json');
	});
});

describe('integers past 2^53', () => {
	const PAST_2_53 = 2n ** 53n + 1n; // 9007199254740993, which a double rounds to 2^53
	const typed = (type: string) => ({ attribute: 'n', type }) as InstanceAttribute;

	it('sends a BigInt column its exact value over CBOR, and refuses what JSON would round', () => {
		expect(castFilterValue('9007199254740993', typed('BigInt'), 'cbor')).toBe(PAST_2_53);
		expect(castFilterValue('-9007199254740993', typed('BigInt'), 'cbor')).toBe(-PAST_2_53);
		expect(() => castFilterValue('9007199254740993', typed('BigInt'), 'json')).toThrow(
			"9007199254740993 can't be searched exactly over this connection, which sends searches as JSON: as a number it becomes 9007199254740992.",
		);
		expect(() => castFilterValue('9007199254740993', typed('BigInt'))).toThrow('sends searches as JSON');
	});

	it('keeps an integer a double holds as a number, and sends a BigInt over CBOR past 2^53 all the same', () => {
		expect(castFilterValue('9007199254740992', typed('BigInt'), 'cbor')).toBe(2 ** 53);
		expect(castFilterValue('-9007199254740992', typed('BigInt'), 'json')).toBe(-(2 ** 53));
		expect(castFilterValue('36028797018963968', typed('BigInt'), 'cbor')).toBe(2n ** 55n);
		// Harper's JSON parse reads 2^55 back exactly.
		expect(castFilterValue('36028797018963968', typed('BigInt'), 'json')).toBe(2 ** 55);
	});

	it("refuses an integer no double reaches, and keeps parseInt's grammar for the rest", () => {
		const huge = `1${'0'.repeat(400)}`;
		expect(castFilterValue(huge, typed('BigInt'), 'cbor')).toBe(10n ** 400n);
		expect(() => castFilterValue(huge, typed('BigInt'), 'json')).toThrow("a number can't hold it");
		expect(castFilterValue(' 12abc', typed('BigInt'), 'cbor')).toBe(12);
		expect(castFilterValue('+9007199254740993', typed('BigInt'), 'cbor')).toBe(PAST_2_53);
		expect(castFilterValue('1.9', typed('Int'), 'cbor')).toBe(1);
		expect(() => castFilterValue('abc', typed('BigInt'), 'cbor')).toThrow('does not appear to be a valid number');
	});

	it('reads an Int or BigInt exponent as all of its integer, not its leading digit', () => {
		expect(castFilterValue('1e23', typed('BigInt'), 'cbor')).toBe(10n ** 23n);
		expect(castFilterValue('9.007199254740993e15', typed('BigInt'), 'cbor')).toBe(PAST_2_53);
		expect(() => castFilterValue('1e23', typed('BigInt'), 'json')).toThrow(
			"100000000000000000000000 can't be searched exactly over this connection",
		);
		expect(() => castFilterValue('9.007199254740993e15', typed('Int'), 'cbor')).toThrow(
			"An Int column can't be searched for 9007199254740993 exactly",
		);
		expect(castFilterValue('1e3', typed('Int'), 'json')).toBe(1000);
		expect(castFilterValue(' 1.5e0 ', typed('Int'), 'json')).toBe(1);
		expect(() => castFilterValue('1e400', typed('BigInt'), 'cbor')).toThrow(
			'1e400 is too large to read from an exponent. Enter its digits instead.',
		);
		expect(castFilterValue('0e9999999999', typed('BigInt'), 'cbor')).toBe(0);
		expect(castFilterValue(`-0.0e${'9'.repeat(320)}`, typed('Int'), 'json')).toBe(0);
	});

	it('refuses an Int or a Long that would round on either connection, since Harper takes only a number there', () => {
		for (const encoding of ['cbor', 'json'] as const) {
			expect(() => castFilterValue('9007199254740993', typed('Long'), encoding)).toThrow(
				"A Long column can't be searched for 9007199254740993 exactly: Harper takes only a number there, and as a number it becomes 9007199254740992.",
			);
			expect(() => castFilterValue('9007199254740993', typed('Int'), encoding)).toThrow(
				"An Int column can't be searched for 9007199254740993 exactly",
			);
		}
		expect(castFilterValue('9007199254740992', typed('Long'), 'cbor')).toBe(2 ** 53);
		// A Long was read with parseFloat: a decimal or an exponent is still a double.
		expect(castFilterValue('1.5', typed('Long'), 'cbor')).toBe(1.5);
		expect(castFilterValue('1e3', typed('Long'), 'cbor')).toBe(1000);
		expect(castFilterValue('9007199254740992.0', typed('Long'), 'cbor')).toBe(2 ** 53);
	});

	it('refuses a Long written with a decimal or an exponent where the double rounds it', () => {
		for (const written of ['9007199254740993.0', '9.007199254740993e15', '18014398509481990.0', '1e23']) {
			expect(() => castFilterValue(written, typed('Long'), 'cbor')).toThrow(
				'exactly: Harper takes only a number there',
			);
		}
		expect(() => castFilterValue('9007199254740992.5', typed('Long'), 'cbor')).toThrow(
			"9007199254740992.5 can't be searched exactly: a number keeps about 16 digits.",
		);
	});

	it('reads an untyped decimal integer exactly, and leaves an exponent form a string, as autoCast does', () => {
		expect(castFilterValue('9007199254740993.0', undefined, 'cbor')).toBe(PAST_2_53);
		expect(() => castFilterValue('9007199254740993.0', undefined, 'json')).toThrow('sends searches as JSON');
		expect(castFilterValue('9007199254740992.0', undefined, 'json')).toBe(2 ** 53);
		expect(castFilterValue('9007199254740993e0', undefined, 'cbor')).toBe('9007199254740993e0');
		expect(() => castFilterValue('9007199254740992.5', undefined, 'cbor')).toThrow('a number keeps about 16 digits');
	});

	it('treats an untyped integer literal like a BigInt column', () => {
		expect(castFilterValue(' 9007199254740993 ', undefined, 'cbor')).toBe(PAST_2_53);
		expect(castFilterValue('9007199254740993', typed('Any'), 'cbor')).toBe(PAST_2_53);
		expect(() => castFilterValue('9007199254740993', undefined, 'json')).toThrow('sends searches as JSON');
		expect(castFilterValue('5', undefined, 'json')).toBe(5);
		expect(castFilterValue('007', undefined, 'cbor')).toBe('007');
		expect(castFilterValue('1.5', undefined, 'cbor')).toBe(1.5);
	});

	it('carries the encoding into a range and into a relationship filter on the related key', () => {
		const bigint = typed('BigInt');
		expect(
			translateColumnFilterToSearchConditions(
				'n',
				'>= 9007199254740993 & < 9007199254740999',
				bigint,
				undefined,
				'cbor',
			)
				.map(({ search_value }) => search_value),
		).toEqual([PAST_2_53, PAST_2_53 + 6n]);
		const owner = {
			relatedTableName: 'Owner',
			relatedPrimaryKey: 'id',
			relatedAttributes: [{ attribute: 'id', type: 'BigInt' }],
			foreignKeyAttribute: 'ownerId',
			isToMany: false,
			resolvable: true,
		};
		expect(translateColumnFilterToSearchCondition('owner', '.id 9007199254740993', undefined, owner, 'cbor')).toEqual({
			search_attribute: 'ownerId',
			search_type: 'equals',
			search_value: PAST_2_53,
		});
		expect(() => translateColumnFilterToSearchCondition('owner', '.id 9007199254740993', undefined, owner)).toThrow(
			'sends searches as JSON',
		);
	});
});

describe('searchFiltersIdentity', () => {
	const condition = (search_value: unknown): SearchFilter => ({
		search_attribute: 'n',
		search_type: 'equals',
		search_value,
	});

	it('tells a BigInt, a number and a string apart without throwing', () => {
		const identities = [5n, 5, '5', 'b:5', ['5'], [5n]].map((value) => searchFiltersIdentity([condition(value)]));
		expect(new Set(identities).size).toBe(identities.length);
	});

	it('tells filters apart however deep they nest', () => {
		const nest = (leaf: SearchFilter, depth: number): SearchFilter[] =>
			depth === 0 ? [leaf] : [{ operator: 'and', conditions: nest(leaf, depth - 1) }];
		expect(searchFiltersIdentity(nest(condition(1), 40))).not.toBe(searchFiltersIdentity(nest(condition(2), 40)));
	});

	it('is the same string for the same array, and keys the query by it', () => {
		const filters = [condition(2n ** 60n)];
		expect(searchFiltersIdentity(filters)).toBe(searchFiltersIdentity(filters));
		const { client } = fakeHarperClient(() => ({ body: [] }));
		const options = getSearchByConditionsOptions({
			enabled: true,
			entityId: 'instance-1',
			instanceClient: client,
			databaseName: 'data',
			tableName: 'pets',
			conditions: filters,
			sort: { attribute: '', descending: false },
			pageIndex: 0,
			pageSize: 20,
			onlyIfCached: false,
		});
		expect(options.queryKey).toContain(searchFiltersIdentity(filters));
		expect(() => JSON.stringify(options.queryKey)).not.toThrow();
	});
});

describe('getSearchByConditions with a BigInt condition', () => {
	const PAST_2_53 = 2n ** 53n + 1n;
	const params = {
		entityId: 'instance-1',
		databaseName: 'data',
		tableName: 'pets',
		conditions: [{
			search_attribute: 'ownerId',
			search_type: 'between' as const,
			search_value: [PAST_2_53, PAST_2_53 + 1n],
		}],
		sort: { attribute: '', descending: false },
		pageIndex: 0,
		pageSize: 20,
		onlyIfCached: false,
	};

	it('sends a CBOR body and reads a JSON answer, as a list holding a Blob needs', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [{ id: 'p1' }] }));

		const { data } = await getSearchByConditions({ ...params, instanceClient: client });

		expect(data).toEqual([{ id: 'p1' }]);
		expect(requests).toEqual([{ cbor: true, jsonAnswer: true, body: expect.anything() }]);
		expect(requests[0].body.conditions).toEqual([{
			...params.conditions[0],
			search_value: [PAST_2_53, PAST_2_53 + 1n],
		}]);
	});

	it('keeps an export’s answer as text', async () => {
		const { client } = fakeHarperClient(() => ({ body: [{ id: 'p1', n: PAST_2_53 }] }));

		const { data } = await getSearchByConditions({ ...params, instanceClient: client, responseType: 'text' });

		expect(data).toBe('[{"id":"p1","n":9007199254740993}]');
	});

	it("refuses through Fabric's proxy without sending anything", async () => {
		const { client, requests } = fakeHarperClient(
			() => ({ body: [] }),
			'https://cm.example.com/Cluster/cluster-1/operation',
		);

		await expect(getSearchByConditions({ ...params, instanceClient: client })).rejects.toThrow(
			"This connection sends searches as JSON, which can't hold an integer this large exactly.",
		);
		expect(requests).toEqual([]);
	});

	it('finds a nested BigInt too', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [] }));
		const conditions = [{
			operator: 'or' as const,
			conditions: [{ ...params.conditions[0], search_value: PAST_2_53 }],
		}];

		await getSearchByConditions({ ...params, conditions, instanceClient: client });

		expect(requests[0].cbor).toBe(true);
	});

	it('finds a BigInt however deep the groups go', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [] }));
		let conditions: SearchFilter[] = [{ ...params.conditions[0], search_value: PAST_2_53 }];
		for (let depth = 0; depth < 40; depth++) {
			conditions = [{ operator: 'and', conditions }];
		}

		await getSearchByConditions({ ...params, conditions, instanceClient: client });

		expect(requests).toEqual([{ cbor: true, jsonAnswer: true, body: expect.anything() }]);
	});

	it('finds a BigInt inside an object value', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [] }));
		const conditions = [{ search_attribute: 'owner', search_type: 'equals' as const, search_value: { id: PAST_2_53 } }];

		await getSearchByConditions({ ...params, conditions, instanceClient: client });

		expect(requests).toEqual([{ cbor: true, jsonAnswer: true, body: expect.anything() }]);
	});
});
