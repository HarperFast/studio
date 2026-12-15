import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import {
	isReparsedOperand,
	SearchCondition,
	SearchFilter,
} from '@/integrations/api/instance/database/getSearchByConditions';
import { describe, expect, it, vi } from 'vitest';
import {
	comparatorsFor,
	conditionsToFilterTree,
	conditionsToJson,
	describeSearchFilters,
	editFilterRule,
	filterFields,
	FilterGroup,
	FilterRule,
	filterTreeToConditions,
	newFilterGroup,
	newFilterRule,
	parseConditionsJson,
	updateFilterNode,
} from './filterTree';

const attributes: InstanceAttribute[] = [
	{ attribute: 'id', type: 'ID', is_primary_key: true },
	{ attribute: 'name', type: 'String', indexed: {} },
	{ attribute: 'price', type: 'Float' },
	{ attribute: 'count', type: 'Int', indexed: {} },
	{ attribute: 'active', type: 'Boolean' },
	{ attribute: 'createdAt', type: 'Date', indexed: {} },
	{ attribute: 'photo', type: 'Blob' },
	{ attribute: 'embedding', type: 'Any', indexed: { type: 'HNSW' } },
	{ attribute: 'brandId', type: 'ID', indexed: {} },
	{ attribute: 'brand', type: 'Brand' },
];
const attributesMap = Object.fromEntries(attributes.map((attribute) => [attribute.attribute, attribute]));
const relationshipInfoMap: Record<string, RelationshipAttributeInfo> = {
	brand: {
		relatedTableName: 'Brand',
		relatedPrimaryKey: 'id',
		relatedAttributes: [
			{ attribute: 'id', type: 'ID', is_primary_key: true },
			{ attribute: 'name', type: 'String' },
			{ attribute: 'logo', type: 'Bytes' },
		],
		isToMany: false,
		resolvable: true,
		foreignKeyAttribute: 'brandId',
	},
};
const schema = { attributesMap, relationshipInfoMap };

function rule(path: string[], comparator: FilterRule['comparator'], value = '', valueTo = ''): FilterRule {
	return { ...newFilterRule(), path, comparator, value, valueTo };
}

describe('filterFields', () => {
	it('offers what the grid filters, then each related attribute as a join', () => {
		expect(filterFields(attributes, relationshipInfoMap).map(({ label, indexed }) => [label, indexed])).toEqual([
			['id', true],
			['name', true],
			['price', false],
			['count', true],
			['active', false],
			['createdAt', true],
			['brandId', true],
			['brand.id', true],
			['brand.name', false],
		]);
	});

	it('judges a join on the related key by the stored foreign key it is sent as', () => {
		const withKey = (brandId: InstanceAttribute) =>
			filterFields(
				attributes.map((attribute) => attribute.attribute === 'brandId' ? brandId : attribute),
				relationshipInfoMap,
			)
				.find(({ label }) => label === 'brand.id');
		expect(withKey({ attribute: 'brandId', type: 'Int' })).toMatchObject({ indexed: false, type: 'Int' });
		expect(withKey({ attribute: 'brandId' })).toMatchObject({ indexed: false, type: 'ID' });
	});
});

describe('comparatorsFor', () => {
	it('offers Harper’s only boolean comparison for a Boolean, and no text matching for a number', () => {
		expect(comparatorsFor('Boolean')).toEqual(['equals', 'is_null']);
		expect(comparatorsFor('Int')).not.toContain('contains');
		expect(comparatorsFor('String')).toContain('contains');
		expect(comparatorsFor(undefined)).toContain('between');
	});
});

describe('filterTreeToConditions', () => {
	it('sends a root "all of" as the top-level list, casting each value to its field’s type', () => {
		const tree = newFilterGroup('and', [
			rule(['name'], 'starts_with', 'Jo'),
			rule(['count'], 'greater_than', '3'),
			rule(['active'], 'equals', 'true'),
			rule(['createdAt'], 'less_than', '2026-01-31'),
		]);
		expect(filterTreeToConditions(tree, schema)).toEqual([
			{ search_attribute: 'name', search_type: 'starts_with', search_value: 'Jo' },
			{ search_attribute: 'count', search_type: 'greater_than', search_value: 3 },
			{ search_attribute: 'active', search_type: 'equals', search_value: true },
			{ search_attribute: 'createdAt', search_type: 'less_than', search_value: '2026-01-31T00:00:00.000Z' },
		]);
	});

	it('sends a root "any of" as one group, and nests groups', () => {
		const tree = newFilterGroup('or', [
			rule(['name'], 'equals', 'John'),
			newFilterGroup('and', [rule(['price'], 'between', '1.5', '9'), rule(['brand', 'name'], 'contains', 'acme')]),
		]);
		expect(filterTreeToConditions(tree, schema)).toEqual([{
			operator: 'or',
			conditions: [
				{ search_attribute: 'name', search_type: 'equals', search_value: 'John' },
				{
					operator: 'and',
					conditions: [
						{ search_attribute: 'price', search_type: 'between', search_value: [1.5, 9] },
						{ search_attribute: ['brand', 'name'], search_type: 'contains', search_value: 'acme' },
					],
				},
			],
		}]);
	});

	it('drops blank rows and empty groups, and unwraps a group of one', () => {
		const tree = newFilterGroup('and', [
			newFilterRule(),
			newFilterGroup('or', []),
			newFilterGroup('or', [rule(['name'], 'equals', 'John')]),
		]);
		expect(filterTreeToConditions(tree, schema)).toEqual([
			{ search_attribute: 'name', search_type: 'equals', search_value: 'John' },
		]);
		expect(filterTreeToConditions(newFilterGroup('or', []), schema)).toEqual([]);
	});

	it('sends "is null" as equals null, and a join on the related key as its stored foreign key', () => {
		const tree = newFilterGroup('and', [rule(['price'], 'is_null'), rule(['brand', 'id'], 'equals', 'b1')]);
		expect(filterTreeToConditions(tree, schema)).toEqual([
			{ search_attribute: 'price', search_type: 'equals', search_value: null },
			{ search_attribute: 'brandId', search_type: 'equals', search_value: 'b1' },
		]);
	});

	it('names the field when a rule is incomplete or its value doesn’t fit', () => {
		const convert = (...rules: FilterRule[]) => () => filterTreeToConditions(newFilterGroup('and', rules), schema);
		expect(convert(rule([], 'equals', 'x'))).toThrow('Pick a field for every condition.');
		expect(convert(rule([], 'is_null'))).toThrow('Pick a field for every condition.');
		expect(convert(rule([], 'greater_than'))).toThrow('Pick a field for every condition.');
		expect(convert(rule(['name'], 'equals'))).toThrow('Enter a value for name.');
		expect(convert(rule(['name'], 'equals', '  '))).toThrow('Enter a value for name.');
		expect(convert(rule(['count'], 'equals', 'many'))).toThrow('count: many does not appear to be a valid number.');
		expect(convert(rule(['createdAt'], 'equals', 'soon'))).toThrow(
			'createdAt: soon does not appear to be a valid date.',
		);
		expect(convert(rule(['price'], 'between', '1'))).toThrow('Enter a value for price.');
		expect(convert(rule(['extra'], 'greater_than', 'true'))).toThrow(
			'extra: is greater than needs a string or a number.',
		);
	});

	it('sends a guessed value as the JSON Harper would compare', () => {
		const convert = (...rules: FilterRule[]) => filterTreeToConditions(newFilterGroup('and', rules), schema);
		expect(convert(rule(['extra'], 'greater_than', '2026-01-31T00:00:00Z'))).toEqual([
			{ search_attribute: 'extra', search_type: 'greater_than', search_value: '2026-01-31T00:00:00.000Z' },
		]);
		expect(convert(rule(['extra'], 'equals', 'NaN'), rule(['extra'], 'equals', 'toString'))).toEqual([
			{ search_attribute: 'extra', search_type: 'equals', search_value: 'NaN' },
			{ search_attribute: 'extra', search_type: 'equals', search_value: 'toString' },
		]);
		expect(() => convert(rule(['price'], 'greater_than', 'Infinity'))).toThrow(
			'price: Infinity does not appear to be a valid number.',
		);
	});

	it('casts a join on the related key by the stored foreign key’s type', () => {
		const intKeys = {
			attributesMap: { ...attributesMap, brandId: { attribute: 'brandId', type: 'Int' } },
			relationshipInfoMap,
		};
		expect(filterTreeToConditions(newFilterGroup('and', [rule(['brand', 'id'], 'equals', '42')]), intKeys)).toEqual([
			{ search_attribute: 'brandId', search_type: 'equals', search_value: 42 },
		]);
		const untyped = { attributesMap: { ...attributesMap, brandId: { attribute: 'brandId' } }, relationshipInfoMap };
		expect(filterTreeToConditions(newFilterGroup('and', [rule(['brand', 'id'], 'equals', '42')]), untyped)).toEqual([
			{ search_attribute: 'brandId', search_type: 'equals', search_value: '42' },
		]);
	});

	it('matches text as typed', () => {
		const convert = (...rules: FilterRule[]) => filterTreeToConditions(newFilterGroup('and', rules), schema);
		expect(
			convert(
				rule(['extra'], 'contains', 'true'),
				rule(['extra'], 'starts_with', '123'),
				rule(['extra'], 'ends_with', ' null '),
			),
		).toEqual([
			{ search_attribute: 'extra', search_type: 'contains', search_value: 'true' },
			{ search_attribute: 'extra', search_type: 'starts_with', search_value: '123' },
			{ search_attribute: 'extra', search_type: 'ends_with', search_value: 'null' },
		]);
	});

	it('refuses to build what the JSON tab would refuse, groups nested more than 32 deep', () => {
		const leaf = { search_attribute: 'a', search_type: 'equals', search_value: 1 } as const;
		const nested = (depth: number): SearchFilter =>
			depth === 0 ? leaf : { operator: 'and', conditions: [nested(depth - 1), leaf] };
		const tree = conditionsToFilterTree([nested(32), leaf]);
		expect(() => filterTreeToConditions(tree, schema)).not.toThrow();
		expect(() => filterTreeToConditions({ ...tree, operator: 'or' }, schema)).toThrow('Groups nest more than 32 deep.');
	});

	it('ignores an upper bound left behind when the comparison stopped being "between"', () => {
		expect(filterTreeToConditions(newFilterGroup('and', [rule([], 'equals', '', '9')]), schema)).toEqual([]);
	});

	it('marks a number parsing changed, as the column filter does, and keeps the mark of one read back', () => {
		const sent = filterTreeToConditions(
			newFilterGroup('and', [
				rule(['price'], 'equals', '1e-400'),
				rule(['count'], 'equals', '0x10'),
				rule(['count'], 'between', '1', '9.5'),
				rule(['count'], 'equals', '42'),
				rule(['price'], 'equals', '1.5'),
				// Harper parses these digits to the same double
				rule(['price'], 'equals', '1.0000000000000001'),
			]),
			schema,
		) as SearchCondition[];
		expect(sent.map(isReparsedOperand)).toEqual([true, true, true, false, false, false]);

		const tree = conditionsToFilterTree([sent[0], sent[3]], schema);
		expect((filterTreeToConditions(tree, schema) as SearchCondition[]).map(isReparsedOperand)).toEqual([true, false]);
		const [underflowed] = tree.children as FilterRule[];
		const edited = filterTreeToConditions(
			updateFilterNode(tree, underflowed.id, (node) => editFilterRule(node as FilterRule, { value: '2' })),
			schema,
		) as SearchCondition[];
		expect(edited.map(isReparsedOperand)).toEqual([false, false]);
	});

	it('sends a path longer than one join whole', () => {
		expect(filterTreeToConditions(newFilterGroup('and', [rule(['brand', 'id', 'x'], 'equals', 'v')]), schema))
			.toEqual([{ search_attribute: ['brand', 'id', 'x'], search_type: 'equals', search_value: 'v' }]);
	});
});

describe('conditionsToFilterTree', () => {
	const strip = (group: FilterGroup): unknown => ({
		operator: group.operator,
		children: group.children.map((child) =>
			child.kind === 'group'
				? strip(child)
				: { path: child.path, comparator: child.comparator, value: child.value, valueTo: child.valueTo }
		),
	});

	it('reads back what it sends, so the dialog reopens on the applied filter', () => {
		const tree = newFilterGroup('or', [
			rule(['name'], 'equals', 'John'),
			newFilterGroup('and', [rule(['price'], 'between', '1.5', '9'), rule(['price'], 'is_null')]),
		]);
		const sent = filterTreeToConditions(tree, schema);
		expect(strip(conditionsToFilterTree(sent))).toEqual(strip(tree));
		expect(filterTreeToConditions(conditionsToFilterTree(sent), schema)).toEqual(sent);
	});

	it('reads a stored foreign key back as the join the builder offered, and sends it the same way', () => {
		const sent = filterTreeToConditions(newFilterGroup('and', [rule(['brand', 'id'], 'equals', 'b1')]), schema);
		expect(sent).toEqual([{ search_attribute: 'brandId', search_type: 'equals', search_value: 'b1' }]);
		const tree = conditionsToFilterTree(sent, schema);
		expect((tree.children[0] as FilterRule).path).toEqual(['brand', 'id']);
		expect(filterTreeToConditions(tree, schema)).toEqual(sent);
		expect((conditionsToFilterTree(sent).children[0] as FilterRule).path).toEqual(['brandId']);
	});

	it('keeps a value it read back as it was while its text is unedited and it names the same field', () => {
		const tree = conditionsToFilterTree([
			{ search_attribute: 'extra', search_type: 'equals', search_value: '123' },
			{ search_attribute: 'count', search_type: 'eq', search_value: 4 },
			{ search_attribute: 'extra', search_type: 'between', search_value: ['1', '9'] },
		]);
		expect(filterTreeToConditions(tree, schema)).toEqual([
			{ search_attribute: 'extra', search_type: 'equals', search_value: '123' },
			{ search_attribute: 'count', search_type: 'equals', search_value: 4 },
			{ search_attribute: 'extra', search_type: 'between', search_value: ['1', '9'] },
		]);

		const [first, , range] = tree.children as FilterRule[];
		const edit = (target: FilterRule, changes: Parameters<typeof editFilterRule>[1]) =>
			filterTreeToConditions(
				updateFilterNode(tree, target.id, (node) => editFilterRule(node as FilterRule, changes)),
				schema,
			);
		expect(edit(first, { comparator: 'not_equal' })[0]).toEqual({
			search_attribute: 'extra',
			search_type: 'not_equal',
			search_value: '123',
		});
		expect(edit(first, { value: '124' })[0]).toEqual({
			search_attribute: 'extra',
			search_type: 'equals',
			search_value: 124,
		});
		expect(edit(first, { path: ['count'] })[0]).toEqual({
			search_attribute: 'count',
			search_type: 'equals',
			search_value: 123,
		});
		const seeded = conditionsToFilterTree([
			{ search_attribute: 'extra', search_type: 'equals', search_value: true },
			{ search_attribute: 'extra', search_type: 'equals', search_value: 123 },
		]);
		const asText = updateFilterNode(
			updateFilterNode(
				seeded,
				seeded.children[0].id,
				(node) => editFilterRule(node as FilterRule, { comparator: 'contains' }),
			),
			seeded.children[1].id,
			(node) => editFilterRule(node as FilterRule, { comparator: 'starts_with' }),
		);
		expect(filterTreeToConditions(asText, schema)).toEqual([
			{ search_attribute: 'extra', search_type: 'contains', search_value: 'true' },
			{ search_attribute: 'extra', search_type: 'starts_with', search_value: '123' },
		]);
		const back = editFilterRule(editFilterRule(first, { path: ['count'] }), { path: ['extra'] });
		expect(filterTreeToConditions(newFilterGroup('and', [back]), schema)).toEqual([
			{ search_attribute: 'extra', search_type: 'equals', search_value: '123' },
		]);
		expect(edit(range, { valueTo: '10' })[2]).toEqual({
			search_attribute: 'extra',
			search_type: 'between',
			search_value: ['1', 10],
		});
	});

	it('reads the column filter’s shorthand comparators as the builder’s', () => {
		const tree = conditionsToFilterTree([
			{ search_attribute: 'name', search_type: 'ne', search_value: 'x' },
			{ search_attribute: 'count', search_type: 'eq', search_value: 4 },
		]);
		expect(tree.operator).toBe('and');
		expect(tree.children.map((child) => child.kind === 'rule' && [child.comparator, child.value])).toEqual([
			['not_equal', 'x'],
			['equals', '4'],
		]);
	});
});

describe('parseConditionsJson', () => {
	it('takes the shape Studio sends, nested', () => {
		expect(parseConditionsJson(
			'[{"operator":"or","conditions":[{"search_attribute":["brand","name"],"search_type":"equals","search_value":"a"}]}]',
		)).toEqual([{
			operator: 'or',
			conditions: [{ search_attribute: ['brand', 'name'], search_type: 'equals', search_value: 'a' }],
		}]);
	});

	it('says where the JSON stops being a list of conditions', () => {
		expect(() => parseConditionsJson('[')).toThrow(/^Not valid JSON: /);
		expect(() => parseConditionsJson('{}')).toThrow(/^Not a list of conditions: /);
		expect(() => parseConditionsJson('[{"operator":"or","conditions":[]}]')).toThrow(
			/^Not a list of conditions at 0/,
		);
		expect(() => parseConditionsJson('[{"search_attribute":"a","search_type":"like","search_value":1}]')).toThrow(
			/^Not a list of conditions at 0/,
		);
	});

	// Harper's validator checks only top-level conditions, so a nested one Harper would refuse must stop here.
	it('refuses a value Harper’s validator would, at any depth', () => {
		const parse = (condition: object) => () =>
			parseConditionsJson(JSON.stringify([{ operator: 'or', conditions: [condition, condition] }]));
		expect(parse({ search_attribute: 'a', search_type: 'equals' })).toThrow(
			/^Not a list of conditions at 0\.conditions\.0\.search_value: /,
		);
		expect(parse({ search_attribute: 'a', search_type: 'between', search_value: 5 })).toThrow(
			'between needs two values, each a string or a number',
		);
		expect(parse({ search_attribute: 'a', search_type: 'not_equal', search_value: null })).toThrow(
			'not_equal needs a string or a number',
		);
		expect(parse({ search_attribute: 'a', search_type: 'equals', search_value: null })).not.toThrow();
		expect(parse({ search_attribute: 'a', search_type: 'between', search_value: ['a', 2] })).not.toThrow();
	});

	it('reads the column filter’s shorthand comparators as the ones Harper’s validator lists', () => {
		expect(parseConditionsJson(JSON.stringify([
			{ search_attribute: 'active', search_type: 'eq', search_value: true },
			{ search_attribute: 'name', search_type: 'ne', search_value: 'x' },
		]))).toEqual([
			{ search_attribute: 'active', search_type: 'equals', search_value: true },
			{ search_attribute: 'name', search_type: 'not_equal', search_value: 'x' },
		]);
	});

	it('refuses groups nested more than 32 deep', () => {
		const nested = (depth: number): object =>
			depth === 0
				? { search_attribute: 'a', search_type: 'equals', search_value: 1 }
				: { operator: 'and', conditions: [nested(depth - 1)] };
		expect(() => parseConditionsJson(JSON.stringify([nested(32)]))).not.toThrow();
		expect(() => parseConditionsJson(JSON.stringify([nested(33)]))).toThrow(/groups nest more than 32 deep$/);
	});

	it('marks every condition when a nonzero number underflowed to 0, but not for digits in a string', () => {
		const leaves = (filters: SearchFilter[]): SearchCondition[] =>
			filters.flatMap((filter) => 'operator' in filter ? leaves(filter.conditions) : [filter]);
		const marked = (value: string) =>
			leaves(
				parseConditionsJson(
					`[{"search_attribute":"name","search_type":"equals","search_value":"a"},{"operator":"or","conditions":[{"search_attribute":"price","search_type":"equals","search_value":${value}},{"search_attribute":"count","search_type":"equals","search_value":3}]}]`,
				),
			).map(isReparsedOperand);
		expect(marked('1e-400')).toEqual([true, true, true]);
		expect(marked('-2.5E-500')).toEqual([true, true, true]);
		for (const value of ['0', '0.0', '0e5', '1.5', '"1e-400"', '"a \\" 1e-400"']) {
			expect(marked(value)).toEqual([false, false, false]);
		}
	});

	it('refuses a number JSON would send as null, however deep in the value', () => {
		for (const value of ['1e309', '[1e309]', '{"a":[1,-1e309]}']) {
			expect(() => parseConditionsJson(`[{"search_attribute":"a","search_type":"equals","search_value":${value}}]`))
				.toThrow('equals needs a finite number');
		}
	});
});

describe('describeSearchFilters', () => {
	it('reads as one line, bracketing each group that shares the line', () => {
		expect(describeSearchFilters([
			{ search_attribute: 'status', search_type: 'equals', search_value: 'active' },
			{
				operator: 'or',
				conditions: [
					{ search_attribute: ['owner', 'name'], search_type: 'starts_with', search_value: 'Da' },
					{ search_attribute: 'priority', search_type: 'between', search_value: [2, 5] },
					{ search_attribute: 'due', search_type: 'equals', search_value: null },
				],
			},
		])).toBe(
			'status equals active and (owner.name starts with Da or priority is between 2 and 5 or due is null)',
		);
		expect(describeSearchFilters([{
			operator: 'or',
			conditions: [
				{ search_attribute: 'a', search_type: 'equals', search_value: 1 },
				{ search_attribute: 'b', search_type: 'equals', search_value: 2 },
			],
		}])).toBe('a equals 1 or b equals 2');
	});

	it('names a stored foreign key by the join it stands for, given the schema', () => {
		const filters = [{ search_attribute: 'brandId', search_type: 'equals', search_value: 'b1' }] as const;
		expect(describeSearchFilters([...filters], schema)).toBe('brand.id equals b1');
		expect(describeSearchFilters([...filters])).toBe('brandId equals b1');
	});
});

describe('updateFilterNode', () => {
	it('replaces or removes a node however deep, leaving the rest as they were', () => {
		const inner = rule(['name'], 'equals', 'a');
		const other = rule(['count'], 'equals', '1');
		const group = newFilterGroup('or', [inner]);
		const tree = newFilterGroup('and', [group, other]);

		const changed = updateFilterNode(tree, inner.id, (node) => ({ ...node, value: 'b' } as FilterRule));
		expect(((changed.children[0] as FilterGroup).children[0] as FilterRule).value).toBe('b');
		expect(changed.children[1]).toBe(other);

		expect(updateFilterNode(tree, group.id, () => null).children).toEqual([other]);
	});

	it('keeps every group the edit didn’t reach, so their editors can skip rendering', () => {
		const target = rule(['name'], 'equals', 'a');
		const untouched = newFilterGroup('or', [rule(['count'], 'equals', '1')]);
		const tree = newFilterGroup('and', [newFilterGroup('or', [target]), untouched]);

		const changed = updateFilterNode(tree, target.id, (node) => ({ ...node, value: 'b' } as FilterRule));
		expect(changed).not.toBe(tree);
		expect(changed.children[0]).not.toBe(tree.children[0]);
		expect(changed.children[1]).toBe(untouched);
		expect(updateFilterNode(tree, 'missing', () => null)).toBe(tree);
	});
});

describe('integers past 2^53 in the advanced filter', () => {
	const PAST_2_53 = 2n ** 53n + 1n; // 9007199254740993
	const bigSchema = {
		attributesMap: { ...attributesMap, ownerId: { attribute: 'ownerId', type: 'BigInt' } },
		relationshipInfoMap,
	};

	it('casts a typed value by the connection, and takes a BigInt for every comparator', () => {
		const tree = newFilterGroup('and', [
			rule(['ownerId'], 'greater_than', '9007199254740993'),
			rule(['ownerId'], 'between', '9007199254740993', '9007199254740999'),
		]);
		expect(filterTreeToConditions(tree, { ...bigSchema, encoding: 'cbor' })).toEqual([
			{ search_attribute: 'ownerId', search_type: 'greater_than', search_value: PAST_2_53 },
			{ search_attribute: 'ownerId', search_type: 'between', search_value: [PAST_2_53, PAST_2_53 + 6n] },
		]);
		expect(() => filterTreeToConditions(tree, bigSchema)).toThrow(
			"ownerId: 9007199254740993 can't be searched exactly over this connection",
		);
	});

	it('shows a BigInt and a double past 2^53 by their exact digits', () => {
		const filters: SearchFilter[] = [
			{ search_attribute: 'ownerId', search_type: 'equals', search_value: PAST_2_53 },
			{ search_attribute: 'ownerId', search_type: 'less_than', search_value: 2 ** 55 },
		];
		expect(describeSearchFilters(filters)).toBe(
			'ownerId equals 9007199254740993 and ownerId is less than 36028797018963968',
		);
		const [first] = conditionsToFilterTree(filters).children as FilterRule[];
		expect(first).toMatchObject({ value: '9007199254740993', typedValue: PAST_2_53 });
		const [past64] = conditionsToFilterTree([{ ...filters[0], search_value: 2 ** 70 }]).children as FilterRule[];
		expect(past64).toMatchObject({ value: '1180591620717411303424' });
	});

	it('writes the JSON tab with exact digits and reads back the same values', () => {
		const filters: SearchFilter[] = [{
			operator: 'or',
			conditions: [
				{ search_attribute: 'ownerId', search_type: 'equals', search_value: PAST_2_53 },
				{ search_attribute: 'ownerId', search_type: 'between', search_value: [2 ** 55, 2 ** 70] },
				{ search_attribute: 'name', search_type: 'equals', search_value: '9007199254740993' },
			],
		}];
		const text = conditionsToJson(filters);
		expect(text).toContain('"search_value": 9007199254740993');
		expect(text).toContain('36028797018963968');
		expect(text).toContain('1180591620717411303424');
		expect(parseConditionsJson(text, 'cbor')).toEqual(filters);
	});

	it('reads an integer literal a double would round as a BigInt over CBOR, and refuses it over JSON', () => {
		const text = '[{"search_attribute":"ownerId","search_type":"equals","search_value":-9007199254740993}]';
		expect(parseConditionsJson(text, 'cbor')).toEqual([
			{ search_attribute: 'ownerId', search_type: 'equals', search_value: -PAST_2_53 },
		]);
		expect(() => parseConditionsJson(text)).toThrow(
			"-9007199254740993 can't be searched exactly over this connection, which sends searches as JSON: as a number it becomes -9007199254740992.",
		);
	});

	// A trailing zero in the integer is no excuse: 2^54 + 6 rounds to 2^54 + 8, whose first 16 digits are the same.
	it.each([
		['9007199254740993.0', PAST_2_53],
		['9007199254740993e0', PAST_2_53],
		['9.007199254740993e15', PAST_2_53],
		['90071992547409930e-1', PAST_2_53],
		['18014398509481990.0', 2n ** 54n + 6n],
		['1801439850948199e1', 2n ** 54n + 6n],
		['90071992547409940.0', 90071992547409940n],
		['100000000000000000000000.0', 10n ** 23n],
		['100000000000000000000000e0', 10n ** 23n],
		['1e23', 10n ** 23n],
		['18446744073709552000e0', 18446744073709552000n],
		['1.5e300', 15n * 10n ** 299n],
	])('reads %s as the integer it writes, not the double next to it', (written, integer) => {
		const text = `[{"search_attribute":"ownerId","search_type":"equals","search_value":${written}}]`;
		expect(parseConditionsJson(text, 'cbor')[0]).toMatchObject({ search_value: integer });
		expect(() => parseConditionsJson(text, 'json')).toThrow(`${integer} can't be searched exactly`);
	});

	it('keeps a decimal or exponent form a double holds exactly, and refuses a fraction', () => {
		const filter = (written: string) =>
			`[{"search_attribute":"price","search_type":"equals","search_value":${written}}]`;
		expect(parseConditionsJson(filter('9007199254740992.0'), 'json')[0]).toMatchObject({ search_value: 2 ** 53 });
		expect(parseConditionsJson(filter('1e21'), 'json')[0]).toMatchObject({ search_value: 1e21 });
		// The double 1e23 is written as its exact digits, so it reads back as that double, not as 10^23.
		const double = [{ search_attribute: 'p', search_type: 'equals' as const, search_value: 1e23 }];
		expect(conditionsToJson(double)).toContain('99999999999999991611392');
		expect(parseConditionsJson(conditionsToJson(double))).toEqual(double);
		expect(() => parseConditionsJson(filter('9007199254740992.5'), 'cbor')).toThrow(
			"9007199254740992.5 can't be searched exactly: a number keeps about 16 digits.",
		);
	});

	it('reads an integer past the largest double from its digits', () => {
		const huge = 10n ** 400n;
		const text = conditionsToJson([{ search_attribute: 'ownerId', search_type: 'equals', search_value: huge }]);
		expect(parseConditionsJson(text, 'cbor')[0]).toMatchObject({ search_value: huge });
		expect(() => parseConditionsJson(text, 'json')).toThrow("a number can't hold it");
		expect(() => parseConditionsJson(text.replace(String(huge), '1e400'), 'cbor')).toThrow('needs a finite number');
	});

	it('refuses a number from 2^53 up where the browser gives the reviver no source text', () => {
		const parse = JSON.parse;
		const spy = vi.spyOn(JSON, 'parse').mockImplementation((
			text: string,
			reviver?: (k: string, v: unknown) => unknown,
		) => parse(text, reviver && ((key, value) => reviver(key, value))));
		try {
			expect(() =>
				parseConditionsJson('[{"search_attribute":"n","search_type":"equals","search_value":9007199254740992}]', 'cbor')
			).toThrow("This browser can't read a number from 2^53 up out of JSON exactly. Enter it in the builder.");
			expect(parseConditionsJson('[{"search_attribute":"n","search_type":"equals","search_value":9007199254740991}]'))
				.toHaveLength(1);
		} finally {
			spy.mockRestore();
		}
	});
});
