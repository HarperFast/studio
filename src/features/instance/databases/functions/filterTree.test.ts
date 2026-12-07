import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import {
	comparatorsFor,
	conditionsToFilterTree,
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
		const unindexed = attributes.map((attribute) =>
			attribute.attribute === 'brandId' ? { attribute: 'brandId', type: 'ID' } : attribute
		);
		const field = filterFields(unindexed, relationshipInfoMap).find(({ label }) => label === 'brand.id');
		expect(field?.indexed).toBe(false);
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

	it('ignores an upper bound left behind when the comparison stopped being "between"', () => {
		expect(filterTreeToConditions(newFilterGroup('and', [rule([], 'equals', '', '9')]), schema)).toEqual([]);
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

	it('sends a condition it read back unchanged until its rule is edited', () => {
		const typed = { search_attribute: 'extra', search_type: 'equals', search_value: '123' } as const;
		const tree = conditionsToFilterTree([typed, { search_attribute: 'count', search_type: 'eq', search_value: 4 }]);
		expect(filterTreeToConditions(tree, schema)).toEqual([typed, {
			search_attribute: 'count',
			search_type: 'eq',
			search_value: 4,
		}]);

		const [first] = tree.children as FilterRule[];
		const edited = updateFilterNode(tree, first.id, (node) => editFilterRule(node as FilterRule, { value: '124' }));
		expect(filterTreeToConditions(edited, schema)[0]).toEqual({
			search_attribute: 'extra',
			search_type: 'equals',
			search_value: 124,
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
});
