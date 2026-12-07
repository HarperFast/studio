import { columnOffer } from '@/features/instance/databases/functions/columnInfo';
import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import {
	castFilterValue,
	isSearchGroup,
	SearchComparator,
	SearchCondition,
	SearchFilter,
} from '@/integrations/api/instance/database/getSearchByConditions';
import { z } from 'zod';

/** What the builder offers. `is_null` is sent as `equals null`. */
export type FilterComparator =
	| 'equals'
	| 'not_equal'
	| 'greater_than'
	| 'greater_than_equal'
	| 'less_than'
	| 'less_than_equal'
	| 'between'
	| 'starts_with'
	| 'ends_with'
	| 'contains'
	| 'is_null';

export const COMPARATOR_LABELS: Record<FilterComparator, string> = {
	equals: 'equals',
	not_equal: 'does not equal',
	greater_than: 'is greater than',
	greater_than_equal: 'is at least',
	less_than: 'is less than',
	less_than_equal: 'is at most',
	between: 'is between',
	starts_with: 'starts with',
	ends_with: 'ends with',
	contains: 'contains',
	is_null: 'is null',
};

const RANGE_COMPARATORS: FilterComparator[] = [
	'equals',
	'not_equal',
	'greater_than',
	'greater_than_equal',
	'less_than',
	'less_than_equal',
	'between',
];
const TEXT_COMPARATORS: FilterComparator[] = ['starts_with', 'ends_with', 'contains'];

/** Harper's validator takes only `equals` with a boolean (its other comparators need a string or a number). */
export function comparatorsFor(type: string | undefined): FilterComparator[] {
	switch (type) {
		case 'Boolean':
			return ['equals', 'is_null'];
		case 'Int':
		case 'BigInt':
		case 'Long':
		case 'Float':
		case 'Date':
			return [...RANGE_COMPARATORS, 'is_null'];
		default:
			return [...RANGE_COMPARATORS, ...TEXT_COMPARATORS, 'is_null'];
	}
}

export interface FilterField {
	/** `[attribute]`, or `[relationship, relatedAttribute]` for a join. */
	path: [string] | [string, string];
	label: string;
	type: string | undefined;
	/** Whether an index can answer an `equals` on it. */
	indexed: boolean;
	relatedTableName?: string;
}

export function fieldKey(path: readonly string[]): string {
	return JSON.stringify(path);
}

/**
 * The fields a filter can name: each described attribute the grid would filter, in describe order,
 * then each relationship's filterable related attributes, which Harper answers as a join.
 */
export function filterFields(
	attributes: readonly InstanceAttribute[],
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>>,
): FilterField[] {
	const fields: FilterField[] = [];
	for (const attribute of attributes) {
		if (Object.hasOwn(relationshipInfoMap, attribute.attribute)) {
			continue;
		}
		const { filter } = columnOffer(attribute);
		if (filter === 'index' || filter === 'scan') {
			fields.push({
				path: [attribute.attribute],
				label: attribute.attribute,
				type: attribute.type,
				indexed: filter === 'index',
			});
		}
	}
	for (const [name, info] of Object.entries(relationshipInfoMap)) {
		for (const related of info.relatedAttributes) {
			const { filter } = columnOffer(related);
			if (filter === 'index' || filter === 'scan') {
				fields.push({
					path: [name, related.attribute],
					label: `${name}.${related.attribute}`,
					type: related.type,
					indexed: filter === 'index',
					relatedTableName: info.relatedTableName,
				});
			}
		}
	}
	return fields;
}

export interface FilterRule {
	kind: 'rule';
	id: string;
	/** Empty until a field is picked. */
	path: string[];
	comparator: FilterComparator;
	value: string;
	/** The upper bound of `between`. */
	valueTo: string;
}

export interface FilterGroup {
	kind: 'group';
	id: string;
	operator: 'and' | 'or';
	children: FilterNode[];
}

export type FilterNode = FilterRule | FilterGroup;

let lastNodeId = 0;
function nextNodeId() {
	lastNodeId += 1;
	return `filter-${lastNodeId}`;
}

export function newFilterRule(): FilterRule {
	return { kind: 'rule', id: nextNodeId(), path: [], comparator: 'equals', value: '', valueTo: '' };
}

export function newFilterGroup(operator: 'and' | 'or' = 'and', children: FilterNode[] = []): FilterGroup {
	return { kind: 'group', id: nextNodeId(), operator, children };
}

export function countFilterRules(node: FilterNode): number {
	return node.kind === 'rule' ? 1 : node.children.reduce((count, child) => count + countFilterRules(child), 0);
}

/** The tree with the node `id` replaced by what `update` returns for it, or removed when it returns null. */
export function updateFilterNode(
	root: FilterGroup,
	id: string,
	update: (node: FilterNode) => FilterNode | null,
): FilterGroup {
	return {
		...root,
		children: root.children.flatMap((child) => {
			if (child.id === id) {
				const updated = update(child);
				return updated ? [updated] : [];
			}
			return child.kind === 'group' ? [updateFilterNode(child, id, update)] : [child];
		}),
	};
}

export interface FilterSchema {
	attributesMap: Readonly<Record<string, InstanceAttribute>>;
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>>;
}

function attributeAt(path: readonly string[], schema: FilterSchema): InstanceAttribute | undefined {
	const [name, subProperty] = path;
	if (subProperty === undefined) {
		return Object.hasOwn(schema.attributesMap, name) ? schema.attributesMap[name] : undefined;
	}
	const info = Object.hasOwn(schema.relationshipInfoMap, name) ? schema.relationshipInfoMap[name] : undefined;
	return info?.relatedAttributes.find((related) => related.attribute === subProperty);
}

/**
 * The builder's tree as `search_by_conditions` conditions. The top-level array is an `and`, so an
 * `or` at the root is sent as one group. Blank rows and empty groups are dropped, and a group of one is
 * unwrapped.
 * Throws, naming the field, when a rule is incomplete or its value doesn't fit the field's type.
 */
export function filterTreeToConditions(root: FilterGroup, schema: FilterSchema): SearchFilter[] {
	const converted = convertNode(root, schema);
	if (!converted) {
		return [];
	}
	if (isSearchGroup(converted) && converted.operator === 'and') {
		return converted.conditions;
	}
	return [converted];
}

function convertNode(node: FilterNode, schema: FilterSchema): SearchFilter | undefined {
	if (node.kind === 'rule') {
		return isBlankRule(node) ? undefined : convertRule(node, schema);
	}
	const conditions = node.children.flatMap((child) => {
		const converted = convertNode(child, schema);
		return converted ? [converted] : [];
	});
	if (conditions.length <= 1) {
		return conditions[0];
	}
	return { operator: node.operator, conditions };
}

/** A row nothing has been entered in yet, which the dialog starts with. */
function isBlankRule(rule: FilterRule): boolean {
	return !rule.path.length && !rule.value.trim() && !rule.valueTo.trim();
}

function convertRule(rule: FilterRule, schema: FilterSchema): SearchCondition {
	if (!rule.path.length) {
		throw new Error('Pick a field for every condition.');
	}
	const label = rule.path.join('.');
	const attribute = attributeAt(rule.path, schema);
	const cast = (value: string) => {
		if (!value.trim().length) {
			throw new Error(`Enter a value for ${label}.`);
		}
		try {
			return castFilterValue(value.trim(), attribute);
		} catch (error) {
			throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	const searchAttribute = searchAttributeFor(rule.path, schema);
	switch (rule.comparator) {
		case 'is_null':
			return { search_attribute: searchAttribute, search_type: 'equals', search_value: null };
		case 'between':
			return {
				search_attribute: searchAttribute,
				search_type: 'between',
				search_value: [cast(rule.value), cast(rule.valueTo)],
			};
		default:
			return { search_attribute: searchAttribute, search_type: rule.comparator, search_value: cast(rule.value) };
	}
}

/** A join on the related primary key queries the stored foreign key, as the grid's own filter does. */
function searchAttributeFor(path: readonly string[], schema: FilterSchema): string | string[] {
	const [name, subProperty] = path;
	if (subProperty === undefined) {
		return name;
	}
	const info = Object.hasOwn(schema.relationshipInfoMap, name) ? schema.relationshipInfoMap[name] : undefined;
	if (info?.foreignKeyAttribute && subProperty === info.relatedPrimaryKey) {
		return info.foreignKeyAttribute;
	}
	return [name, subProperty];
}

const COMPARATOR_FROM_SEARCH: Partial<Record<SearchComparator, FilterComparator>> = {
	eq: 'equals',
	equals: 'equals',
	ne: 'not_equal',
	not_equal: 'not_equal',
	greater_than: 'greater_than',
	greater_than_equal: 'greater_than_equal',
	less_than: 'less_than',
	less_than_equal: 'less_than_equal',
	between: 'between',
	starts_with: 'starts_with',
	ends_with: 'ends_with',
	contains: 'contains',
};

function valueText(value: unknown): string {
	if (value === null || value === undefined) {
		return '';
	}
	return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Conditions back into an editable tree: what's applied now, or what the JSON tab holds. */
export function conditionsToFilterTree(filters: readonly SearchFilter[]): FilterGroup {
	if (filters.length === 1 && isSearchGroup(filters[0])) {
		return groupToTree(filters[0]);
	}
	return groupToTree({ operator: 'and', conditions: [...filters] });
}

function groupToTree(group: { operator: 'and' | 'or'; conditions: SearchFilter[] }): FilterGroup {
	return newFilterGroup(
		group.operator,
		group.conditions.map((filter) => isSearchGroup(filter) ? groupToTree(filter) : conditionToRule(filter)),
	);
}

function conditionToRule(condition: SearchCondition): FilterRule {
	const path = Array.isArray(condition.search_attribute) ? condition.search_attribute : [condition.search_attribute];
	const rule = { ...newFilterRule(), path: [...path] };
	if ((condition.search_type === 'equals' || condition.search_type === 'eq') && condition.search_value === null) {
		return { ...rule, comparator: 'is_null' };
	}
	const comparator = COMPARATOR_FROM_SEARCH[condition.search_type] ?? 'equals';
	if (comparator === 'between' && Array.isArray(condition.search_value)) {
		const [from, to] = condition.search_value;
		return { ...rule, comparator, value: valueText(from), valueTo: valueText(to) };
	}
	return { ...rule, comparator, value: valueText(condition.search_value) };
}

const SEARCH_COMPARATORS = [
	'between',
	'contains',
	'ends_with',
	'eq',
	'equals',
	'greater_than',
	'greater_than_equal',
	'less_than',
	'less_than_equal',
	'ne',
	'not_equal',
	'starts_with',
] as const satisfies readonly SearchComparator[];

const searchConditionSchema = z.strictObject({
	search_attribute: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
	search_type: z.enum(SEARCH_COMPARATORS),
	search_value: z.unknown(),
});

const searchFilterSchema: z.ZodType<SearchFilter> = z.lazy(() =>
	z.union([
		searchConditionSchema,
		z.strictObject({ operator: z.enum(['and', 'or']), conditions: z.array(searchFilterSchema).min(1) }),
	])
);

/** Parses the JSON tab: the same shape Studio sends, so it reads back what it showed. */
export function parseConditionsJson(text: string): SearchFilter[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw new Error(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	const result = z.array(searchFilterSchema).safeParse(parsed);
	if (!result.success) {
		const issue = result.error.issues[0];
		const where = issue.path.length ? ` at ${issue.path.join('.')}` : '';
		throw new Error(`Not a list of conditions${where}: ${issue.message}`);
	}
	return result.data;
}

/** One line for the filter bar, e.g. `status = active and (owner.name starts with Da or priority between 2 and 5)`. */
export function describeSearchFilters(filters: readonly SearchFilter[]): string {
	return filters.map((filter) => describeFilter(filter, filters.length > 1)).join(' and ');
}

function describeFilter(filter: SearchFilter, nested: boolean): string {
	if (isSearchGroup(filter)) {
		const text = filter.conditions.map((child) => describeFilter(child, true)).join(` ${filter.operator} `);
		return nested && filter.conditions.length > 1 ? `(${text})` : text;
	}
	const rule = conditionToRule(filter);
	const field = rule.path.join('.');
	switch (rule.comparator) {
		case 'is_null':
			return `${field} is null`;
		case 'between':
			return `${field} is between ${rule.value} and ${rule.valueTo}`;
		default:
			return `${field} ${COMPARATOR_LABELS[rule.comparator]} ${rule.value}`;
	}
}
