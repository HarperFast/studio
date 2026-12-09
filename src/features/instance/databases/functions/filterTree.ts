import { columnOffer } from '@/features/instance/databases/functions/columnInfo';
import { exactText } from '@/features/instance/databases/functions/formatCellValue';
import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import {
	castFilterValue,
	inexactOverJson,
	isSearchGroup,
	SearchComparator,
	SearchCondition,
	SearchFilter,
} from '@/integrations/api/instance/database/getSearchByConditions';
import type { RecordEncoding } from '@/integrations/api/instance/database/recordEncoding';
import { z } from 'zod';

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
	path: [string] | [string, string];
	key: string;
	label: string;
	type: string | undefined;
	indexed: boolean;
}

export function fieldKey(path: readonly string[]): string {
	return JSON.stringify(path);
}

export function filterFields(
	attributes: readonly InstanceAttribute[],
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>>,
): FilterField[] {
	const fields: FilterField[] = [];
	const field = (path: FilterField['path'], type: string | undefined, indexed: boolean) =>
		fields.push({ path, key: fieldKey(path), label: path.join('.'), type, indexed });
	for (const attribute of attributes) {
		if (Object.hasOwn(relationshipInfoMap, attribute.attribute)) {
			continue;
		}
		const { filter } = columnOffer(attribute);
		if (filter === 'index' || filter === 'scan') {
			field([attribute.attribute], attribute.type, filter === 'index');
		}
	}
	for (const [name, info] of Object.entries(relationshipInfoMap)) {
		for (const related of info.relatedAttributes) {
			const { filter } = columnOffer(related);
			if (filter !== 'index' && filter !== 'scan') {
				continue;
			}
			if (info.foreignKeyAttribute && related.attribute === info.relatedPrimaryKey) {
				// Sent as the stored foreign key (`searchAttributeFor`), so that attribute's type and index decide.
				const foreignKey = attributes.find((attribute) => attribute.attribute === info.foreignKeyAttribute);
				field(
					[name, related.attribute],
					foreignKey?.type ? foreignKey.type : related.type,
					columnOffer(foreignKey).filter === 'index',
				);
				continue;
			}
			field([name, related.attribute], related.type, filter === 'index');
		}
	}
	return fields;
}

export interface FilterRule {
	kind: 'rule';
	id: string;
	path: string[];
	comparator: FilterComparator;
	value: string;
	valueTo: string;
	/**
	 * Values read back from the applied filter, sent as they were while the rule names `typedPath` and their
	 * text is unedited: the text can't say whether `123` was the string `"123"` on an `Any` field.
	 */
	typedValue?: unknown;
	typedValueTo?: unknown;
	typedPath?: string[];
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

export function editFilterRule(
	rule: FilterRule,
	changes: Partial<Pick<FilterRule, 'path' | 'comparator' | 'value' | 'valueTo'>>,
): FilterRule {
	return {
		...rule,
		...changes,
		typedValue: changes.value !== undefined ? undefined : rule.typedValue,
		typedValueTo: changes.valueTo !== undefined ? undefined : rule.typedValueTo,
	};
}

function samePath(a: readonly string[], b: readonly string[] | undefined): boolean {
	return !!b && a.length === b.length && a.every((part, index) => part === b[index]);
}

export function updateFilterNode(
	root: FilterGroup,
	id: string,
	update: (node: FilterNode) => FilterNode | null,
): FilterGroup {
	let changed = false;
	const children = root.children.flatMap((child) => {
		if (child.id === id) {
			changed = true;
			const updated = update(child);
			return updated ? [updated] : [];
		}
		if (child.kind === 'rule') {
			return [child];
		}
		const updated = updateFilterNode(child, id, update);
		changed ||= updated !== child;
		return [updated];
	});
	return changed ? { ...root, children } : root;
}

export interface FilterSchema {
	attributesMap: Readonly<Record<string, InstanceAttribute>>;
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>>;
	/** The connection's, for `castFilterValue`. */
	encoding?: RecordEncoding;
}

function relationshipAt(path: readonly string[], schema: FilterSchema): RelationshipAttributeInfo | undefined {
	return path.length === 2 && Object.hasOwn(schema.relationshipInfoMap, path[0])
		? schema.relationshipInfoMap[path[0]]
		: undefined;
}

function attributeAt(path: readonly string[], schema: FilterSchema): InstanceAttribute | undefined {
	if (path.length === 1) {
		return Object.hasOwn(schema.attributesMap, path[0]) ? schema.attributesMap[path[0]] : undefined;
	}
	const info = relationshipAt(path, schema);
	const foreignKey = info?.foreignKeyAttribute && path[1] === info.relatedPrimaryKey
			&& Object.hasOwn(schema.attributesMap, info.foreignKeyAttribute)
		? schema.attributesMap[info.foreignKeyAttribute]
		: undefined;
	return foreignKey?.type ? foreignKey : info?.relatedAttributes.find((related) => related.attribute === path[1]);
}

/** The top-level array is an `and`, so an `or` at the root is sent as one group. */
export function filterTreeToConditions(root: FilterGroup, schema: FilterSchema): SearchFilter[] {
	const converted = convertNode(root, schema);
	if (!converted) {
		return [];
	}
	const conditions = isSearchGroup(converted) && converted.operator === 'and' ? converted.conditions : [converted];
	if (Math.max(...conditions.map(groupDepth)) > MAX_JSON_GROUP_DEPTH) {
		throw new Error(`Groups nest more than ${MAX_JSON_GROUP_DEPTH} deep.`);
	}
	return conditions;
}

function groupDepth(filter: SearchFilter): number {
	return isSearchGroup(filter) ? 1 + Math.max(...filter.conditions.map(groupDepth)) : 0;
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

function isBlankRule(rule: FilterRule): boolean {
	return !rule.path.length && rule.comparator === 'equals' && !rule.value.trim();
}

function convertRule(rule: FilterRule, schema: FilterSchema): SearchCondition {
	if (!rule.path.length) {
		throw new Error('Pick a field for every condition.');
	}
	const label = rule.path.join('.');
	const attribute = attributeAt(rule.path, schema);
	const typedHere = samePath(rule.path, rule.typedPath);
	const matchesText = TEXT_COMPARATORS.includes(rule.comparator);
	const cast = (value: string, typed: unknown) => {
		if (typedHere && typed !== undefined && (!matchesText || typeof typed === 'string')) {
			return typed;
		}
		if (!value.trim().length) {
			throw new Error(`Enter a value for ${label}.`);
		}
		if (matchesText) {
			return value.trim();
		}
		try {
			return castFilterValue(value.trim(), attribute, schema.encoding);
		} catch (error) {
			throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	const searchAttribute = searchAttributeFor(rule.path, schema);
	let condition: SearchCondition;
	switch (rule.comparator) {
		case 'is_null':
			return { search_attribute: searchAttribute, search_type: 'equals', search_value: null };
		case 'between':
			condition = {
				search_attribute: searchAttribute,
				search_type: 'between',
				search_value: [cast(rule.value, rule.typedValue), cast(rule.valueTo, rule.typedValueTo)],
			};
			break;
		default:
			condition = {
				search_attribute: searchAttribute,
				search_type: rule.comparator,
				search_value: cast(rule.value, rule.typedValue),
			};
	}
	const problem = searchValueProblem(condition.search_type, condition.search_value);
	if (problem) {
		throw new Error(`${label}: ${COMPARATOR_LABELS[rule.comparator]} ${problem}.`);
	}
	return condition;
}

function searchAttributeFor(path: readonly string[], schema: FilterSchema): string | string[] {
	if (path.length === 1) {
		return path[0];
	}
	const info = relationshipAt(path, schema);
	if (info?.foreignKeyAttribute && path[1] === info.relatedPrimaryKey) {
		return info.foreignKeyAttribute;
	}
	return [...path];
}

/**
 * What Harper's validator lists as a condition's value (`validation/searchValidator.ts`): any value but
 * `undefined` with `equals`, two strings or numbers with `between`, otherwise one; plus a BigInt, which a CBOR
 * request carries and Harper matches by value. Under `allowUnknown` Harper's schema checks no condition's
 * value at all, so Studio checks what it sends.
 */
function searchValueProblem(comparator: SearchComparator, value: unknown): string | undefined {
	const scalar = (item: unknown) => typeof item === 'string' || typeof item === 'bigint' || Number.isFinite(item);
	if (value === undefined) {
		return 'needs a value';
	}
	if (hasNonFiniteNumber(value)) {
		return 'needs a finite number';
	}
	if (comparator === 'equals') {
		return undefined;
	}
	if (comparator === 'between') {
		return Array.isArray(value) && value.length === 2 && value.every(scalar)
			? undefined
			: 'needs two values, each a string or a number';
	}
	return scalar(value) ? undefined : 'needs a string or a number';
}

// JSON sends a non-finite number as `null`.
function hasNonFiniteNumber(value: unknown): boolean {
	if (typeof value === 'number') {
		return !Number.isFinite(value);
	}
	return typeof value === 'object' && value !== null && Object.values(value).some(hasNonFiniteNumber);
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
	if (typeof value !== 'object') {
		return exactText(value);
	}
	return JSON.stringify(value, (_, member: unknown) => typeof member === 'bigint' ? String(member) : member);
}

export function conditionsToFilterTree(filters: readonly SearchFilter[], schema?: FilterSchema): FilterGroup {
	if (filters.length === 1 && isSearchGroup(filters[0])) {
		return groupToTree(filters[0], schema);
	}
	return groupToTree({ operator: 'and', conditions: [...filters] }, schema);
}

function groupToTree(
	group: { operator: 'and' | 'or'; conditions: SearchFilter[] },
	schema?: FilterSchema,
): FilterGroup {
	return newFilterGroup(
		group.operator,
		group.conditions.map((filter) =>
			isSearchGroup(filter) ? groupToTree(filter, schema) : { ...newFilterRule(), ...ruleFields(filter, schema) }
		),
	);
}

function joinForForeignKey(path: string[], schema: FilterSchema | undefined): string[] {
	if (!schema || path.length !== 1) {
		return path;
	}
	for (const [name, info] of Object.entries(schema.relationshipInfoMap)) {
		if (
			info.foreignKeyAttribute === path[0]
			&& info.relatedAttributes.some((related) => related.attribute === info.relatedPrimaryKey)
		) {
			return [name, info.relatedPrimaryKey];
		}
	}
	return path;
}

function ruleFields(
	condition: SearchCondition,
	schema?: FilterSchema,
): Pick<FilterRule, 'path' | 'comparator' | 'value' | 'valueTo' | 'typedValue' | 'typedValueTo' | 'typedPath'> {
	const path = joinForForeignKey(
		Array.isArray(condition.search_attribute) ? [...condition.search_attribute] : [condition.search_attribute],
		schema,
	);
	if ((condition.search_type === 'equals' || condition.search_type === 'eq') && condition.search_value === null) {
		return { path, comparator: 'is_null', value: '', valueTo: '' };
	}
	const comparator = COMPARATOR_FROM_SEARCH[condition.search_type] ?? 'equals';
	if (comparator === 'between' && Array.isArray(condition.search_value)) {
		const [from, to] = condition.search_value;
		return {
			path,
			comparator,
			value: valueText(from),
			valueTo: valueText(to),
			typedValue: from,
			typedValueTo: to,
			typedPath: path,
		};
	}
	return {
		path,
		comparator,
		value: valueText(condition.search_value),
		valueTo: '',
		typedValue: condition.search_value,
		typedPath: path,
	};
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

// Harper's validator lists neither shorthand, and gives `eq` none of the leeway it gives `equals`.
const SEARCH_TYPE_SHORTHANDS: Partial<Record<SearchComparator, SearchComparator>> = {
	eq: 'equals',
	ne: 'not_equal',
};

const MAX_JSON_GROUP_DEPTH = 32;

const searchConditionSchema = z.strictObject({
	search_attribute: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
	search_type: z.enum(SEARCH_COMPARATORS).transform((type) => SEARCH_TYPE_SHORTHANDS[type] ?? type),
	search_value: z.unknown(),
}).superRefine((condition, context) => {
	const problem = searchValueProblem(condition.search_type, condition.search_value);
	if (problem) {
		context.addIssue({ code: 'custom', path: ['search_value'], message: `${condition.search_type} ${problem}` });
	}
});

const searchGroupSchema = z.strictObject({
	operator: z.enum(['and', 'or']),
	conditions: z.array(z.unknown()).min(1),
});

const JSON_NUMBER = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

function significantDigits(numberText: string): string {
	const [mantissa] = numberText.toLowerCase().split('e');
	return mantissa.replace(/[-+.]/g, '').replace(/^0+/, '').replace(/0+$/, '');
}

function keepsDigits(value: number, source: string): boolean {
	const written = significantDigits(source);
	return written.length <= 100 && significantDigits(value.toPrecision(Math.max(written.length, 1))) === written;
}

/** `null` for a fraction. */
function integerWritten(source: string): bigint | null {
	const [, sign, whole, fraction = '', exponent = '0'] = JSON_NUMBER.exec(source) ?? [];
	if (whole === undefined) {
		return null;
	}
	const digits = (whole + fraction).replace(/^0+/, '') || '0';
	const shift = Number(exponent) - fraction.length;
	if (shift >= 0) {
		return BigInt(sign + digits) * 10n ** BigInt(shift);
	}
	return /^0*$/.test(digits.slice(shift)) ? BigInt(sign + (digits.slice(0, shift) || '0')) : null;
}

/** Doubles from 2^64 up are written in shortest exponent form, which `parseConditionsJson` reads back as the double. */
export function conditionsToJson(filters: readonly SearchFilter[]): string {
	const marker = `@@exact-${Math.random().toString(36).slice(2)}@@`;
	const text = JSON.stringify(filters, (_, value: unknown) => {
		if (typeof value === 'bigint') {
			return marker + String(value);
		}
		if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
			return marker + (Math.abs(value) < 2 ** 64 ? String(BigInt(value)) : value.toExponential());
		}
		return value;
	}, 2);
	return text.replace(new RegExp(`"${marker}([^"]+)"`, 'g'), '$1');
}

/**
 * The JSON tab's text as filters. A number from 2^53 up is checked against its source text (`context.source`, from
 * Chrome 114, Firefox 135, Safari 18.4; without it such a number is refused). An integer the double rounds is a
 * BigInt on a CBOR connection and refused over JSON. A decimal or exponent form is a float when the double keeps
 * every digit written (`1.5e300`); one that loses digits is an integer in another form (`9007199254740993.0`) or
 * refused.
 */
export function parseConditionsJson(text: string, encoding: RecordEncoding = 'json'): SearchFilter[] {
	let parsed: unknown;
	let refusal: string | undefined;
	const exact = (integer: bigint, value: number) => {
		if (encoding === 'cbor') {
			return integer;
		}
		refusal ??= inexactOverJson(integer, value);
		return value;
	};
	try {
		parsed = JSON.parse(text, (_, value: unknown, context?: { source?: string }) => {
			if (typeof value !== 'number' || Math.abs(value) < 2 ** 53) {
				return value;
			}
			const source = context?.source;
			if (source === undefined) {
				refusal ??= "This browser can't read a number from 2^53 up out of JSON exactly. Enter it in the builder.";
				return value;
			}
			if (/^-?\d+$/.test(source)) {
				const integer = BigInt(source);
				return Number.isFinite(value) && BigInt(value) === integer ? value : exact(integer, value);
			}
			// An exponent past the largest double stays Infinity, which the value check refuses.
			if (!Number.isFinite(value) || keepsDigits(value, source)) {
				return value;
			}
			const integer = integerWritten(source);
			if (integer !== null) {
				return exact(integer, value);
			}
			refusal ??= `${source} can't be read exactly: a number keeps about 16 digits.`;
			return value;
		});
	} catch (error) {
		throw new Error(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (refusal) {
		throw new Error(refusal);
	}
	if (!Array.isArray(parsed)) {
		throw new Error('Not a list of conditions: expected an array');
	}
	return parsed.map((filter, index) => parseFilter(filter, [index]));
}

function parseFilter(filter: unknown, at: (string | number)[]): SearchFilter {
	const isGroup = typeof filter === 'object' && filter !== null && Object.hasOwn(filter, 'conditions');
	if (isGroup && at.length > MAX_JSON_GROUP_DEPTH * 2) {
		throw new Error(`Not a list of conditions at ${at.join('.')}: groups nest more than ${MAX_JSON_GROUP_DEPTH} deep`);
	}
	const result = isGroup ? searchGroupSchema.safeParse(filter) : searchConditionSchema.safeParse(filter);
	if (!result.success) {
		const issue = result.error.issues[0];
		throw new Error(`Not a list of conditions at ${[...at, ...issue.path].join('.')}: ${issue.message}`);
	}
	if ('operator' in result.data) {
		const { operator, conditions } = result.data;
		return { operator, conditions: conditions.map((child, index) => parseFilter(child, [...at, 'conditions', index])) };
	}
	return result.data;
}

export function describeSearchFilters(filters: readonly SearchFilter[], schema?: FilterSchema): string {
	return filters.map((filter) => describeFilter(filter, filters.length > 1, schema)).join(' and ');
}

function describeFilter(filter: SearchFilter, nested: boolean, schema: FilterSchema | undefined): string {
	if (isSearchGroup(filter)) {
		const text = filter.conditions.map((child) => describeFilter(child, true, schema)).join(` ${filter.operator} `);
		return nested && filter.conditions.length > 1 ? `(${text})` : text;
	}
	const { path, comparator, value, valueTo } = ruleFields(filter, schema);
	const field = path.join('.');
	switch (comparator) {
		case 'is_null':
			return `${field} is null`;
		case 'between':
			return `${field} is between ${value} and ${valueTo}`;
		default:
			return `${field} ${COMPARATOR_LABELS[comparator]} ${value}`;
	}
}
