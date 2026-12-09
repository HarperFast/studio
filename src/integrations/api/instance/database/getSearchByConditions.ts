import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import {
	GetAttribute,
	RelationshipAttributeInfo,
} from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import {
	isKnownBooleanTypedValue,
	translateKnownBooleanTypedValue,
} from '@/lib/boolean/translateKnownBooleanTypedValue';
import { autoCast } from '@/lib/casting/autoCast';
import { queryOptions } from '@tanstack/react-query';
import { ResponseType } from 'axios';
import { postOperation, readListFallingBackToJson, type RecordEncoding } from './recordEncoding';

interface GetSearchByConditionsParams extends InstanceClientIdConfig {
	enabled: boolean;
	databaseName: string;
	tableName: string;
	conditions: SearchFilter[] | null;
	sort: { attribute: string; descending: boolean };
	pageIndex: number;
	pageSize: number;
	onlyIfCached: boolean;
	/** Defaults to `['*']` (raw records). Pass nested selects to resolve relationship attributes. */
	getAttributes?: GetAttribute[];
	/** Set only once the user has agreed to a filter no index can answer (see `fullScanAttributes`). */
	allowFullScan?: boolean;
	responseType?: ResponseType;
	encoding?: RecordEncoding;
}

export type SearchComparator =
	| 'between'
	| 'contains'
	| 'ends_with'
	| 'eq'
	| 'equals'
	| 'greater_than'
	| 'greater_than_equal'
	| 'less_than'
	| 'less_than_equal'
	| 'ne'
	| 'not_equal'
	| 'starts_with';

export interface SearchCondition {
	/** A single attribute, or a path into a relationship (e.g. `['owner', 'name']`) which the
	 * server executes as a join against the related table. */
	search_attribute: string | string[];
	search_type: SearchComparator;
	search_value: unknown;
}

export interface SearchGroup {
	operator: 'and' | 'or';
	conditions: SearchFilter[];
}

export type SearchFilter = SearchCondition | SearchGroup;

export function isSearchGroup(filter: SearchFilter): filter is SearchGroup {
	return 'conditions' in filter;
}

export function searchFilterLeaves(filters: readonly SearchFilter[]): SearchCondition[] {
	return filters.flatMap((filter) => isSearchGroup(filter) ? searchFilterLeaves(filter.conditions) : [filter]);
}

interface SearchByConditionsRequest {
	operation: 'search_by_conditions';
	database: string;
	table: string;
	conditions: SearchFilter[];
	sort?: { attribute: string; descending: boolean };
	offset: number;
	limit: number;
	get_attributes?: GetAttribute[];
	allowFullScan?: boolean;
	onlyIfCached: boolean;
	noCacheStore: boolean;
}

export function getSearchByConditionsOptions(params: GetSearchByConditionsParams) {
	const {
		enabled,
		entityId,
		databaseName,
		tableName,
		conditions,
		sort,
		pageIndex,
		pageSize,
		onlyIfCached,
		getAttributes,
		encoding = 'json',
	} = params;
	// starts_with, equals, etc
	return queryOptions({
		enabled: enabled && !!conditions,
		queryKey: [
			entityId,
			databaseName,
			tableName,
			'search_by_conditions',
			conditions,
			sort.attribute || 'default',
			sort.descending || false,
			pageIndex || 0,
			pageSize || 0,
			onlyIfCached,
			getAttributes ?? null,
			encoding,
		] as const,
		staleTime: 60_000,
		gcTime: 5_000,
		retry: false,
		queryFn: () => getSearchByConditionsPage(params),
	});
}

export interface SearchByConditionsPage<T> {
	data: T[];
	hasNextPage: boolean;
	encoding: RecordEncoding;
}

/**
 * A search reports no count of what it matched, so a page asks for one record past its end: whether
 * that record comes back is the only exact answer to whether another page follows.
 */
export async function getSearchByConditionsPage<T = Record<string, unknown>>(
	params: Omit<GetSearchByConditionsParams, 'enabled'>,
): Promise<SearchByConditionsPage<T>> {
	const { result: { data }, encoding } = await readListFallingBackToJson(
		params.instanceClient,
		params.encoding ?? 'json',
		(attempt) => getSearchByConditions<T>({ ...params, limit: params.pageSize + 1, encoding: attempt }),
	);
	return { data: data.slice(0, params.pageSize), hasNextPage: data.length > params.pageSize, encoding };
}

export function getSearchByConditions<T = Record<string, unknown>>({
	instanceClient,
	databaseName,
	tableName,
	conditions,
	sort,
	pageIndex,
	pageSize,
	limit = pageSize,
	onlyIfCached,
	getAttributes,
	allowFullScan,
	responseType,
	encoding = 'json',
}: Omit<GetSearchByConditionsParams, 'enabled'> & { limit?: number }) {
	const body = {
		operation: 'search_by_conditions',
		get_attributes: getAttributes ?? ['*'],
		database: databaseName,
		table: tableName,
		conditions: conditions!,
		sort: sort.attribute.length ? sort : undefined,
		offset: pageIndex * pageSize,
		limit,
		// Harper's operations API scans without it (Harper 5's ResourceBridge passes
		// `allowFullScan: true` itself); it carries the user's consent on the wire all the same.
		allowFullScan: allowFullScan || undefined,
		onlyIfCached: onlyIfCached,
		noCacheStore: onlyIfCached,
	} satisfies SearchByConditionsRequest;
	return encoding === 'cbor'
		? postOperation<T[]>(instanceClient, body, 'cbor', { timeout: 0 })
		: instanceClient.post<T[]>('/', body, { timeout: 0, responseType });
}

const reparsedOperands = new WeakSet<SearchCondition>();

export function isReparsedOperand(condition: SearchCondition): boolean {
	return reparsedOperands.has(condition);
}

export function markReparsedOperand(condition: SearchCondition): void {
	reparsedOperands.add(condition);
}

// The grid filters on what parsing kept: '0x10' and '12abc' on 0 and 12, '42.000000000000001' on an integer column
// on 42, and '1e-400' on 0.
export function parsedAsTyped(typed: string, parsed: number, integer: boolean): boolean {
	const literal = typed.trim();
	if (integer) {
		return /^[+-]?\d+$/.test(literal);
	}
	return Number(literal) === parsed && (parsed !== 0 || !/[1-9]/.test(literal.split(/e/i)[0]));
}

export function translateColumnFilterToSearchConditions(
	key: string,
	rawValues: string,
	attribute: InstanceAttribute | undefined,
	relationshipInfo?: RelationshipAttributeInfo,
): SearchCondition[] {
	const split = rawValues.split(/ & /);
	return split.map(rawValue => translateColumnFilterToSearchCondition(key, rawValue, attribute, relationshipInfo));
}

export function translateColumnFilterToSearchCondition(
	key: string,
	rawValue: string,
	attribute: InstanceAttribute | undefined,
	relationshipInfo?: RelationshipAttributeInfo,
): SearchCondition {
	if (!rawValue.startsWith(key)) {
		return translateFilterValue(key, rawValue, attribute, relationshipInfo);
	}
	// The grid reads a value that starts with the column's name without it: `nameplate` in `name` filters on `plate`.
	const condition = translateFilterValue(key, rawValue.substring(key.length), attribute, relationshipInfo);
	reparsedOperands.add(condition);
	return condition;
}

function translateFilterValue(
	key: string,
	rawValue: string,
	attribute: InstanceAttribute | undefined,
	relationshipInfo?: RelationshipAttributeInfo,
): SearchCondition {
	if (relationshipInfo) {
		return translateRelationshipColumnFilter(key, rawValue, relationshipInfo);
	}
	const { comparator, value } = parseComparator(rawValue);
	const condition: SearchCondition = {
		search_attribute: key,
		search_type: comparator,
		search_value: castFilterValue(value, attribute),
	};
	if (!castAsTyped(value, attribute, condition.search_value)) {
		reparsedOperands.add(condition);
	}
	return condition;
}

export function castAsTyped(typed: string, attribute: InstanceAttribute | undefined, cast: unknown): boolean {
	switch (attribute?.type) {
		case 'Int':
		case 'BigInt':
		case 'Long':
		case 'Float':
			return parsedAsTyped(typed, cast as number, attribute.type !== 'Float');
		case 'Boolean':
			return isKnownBooleanTypedValue(typed);
		default:
			return true;
	}
}

export function castFilterValue(value: string, attribute: InstanceAttribute | undefined): unknown {
	switch (attribute?.type) {
		case 'ID':
		case 'String':
		case 'Blob':
		case 'Bytes':
			return value;
		case 'Int':
		case 'BigInt':
		case 'Long':
		case 'Float': {
			const parsed = attribute.type.includes('Int') ? parseInt(value, 10) : parseFloat(value);
			if (!Number.isFinite(parsed)) {
				throw new Error(`${value} does not appear to be a valid number.`);
			}
			return parsed;
		}
		case 'Date': {
			const date = new Date(value);
			if (isNaN(date.getTime())) {
				throw new Error(`${value} does not appear to be a valid date.`);
			}
			return date.toISOString();
		}
		case 'Boolean':
			return translateKnownBooleanTypedValue(value);
		case 'Any':
		default: {
			// Sent as JSON, where a Date is its ISO string and NaN or Infinity is null.
			const cast = autoCast(value);
			if (cast instanceof Date) {
				return isNaN(cast.getTime()) ? value : cast.toISOString();
			}
			return typeof cast === 'number' && !Number.isFinite(cast) ? value : cast;
		}
	}
}

/**
 * A relationship column filters on a sub-property of the related table — `.name Anvil`,
 * `.rating >=4` — which the server runs as a join (`search_attribute: [column, subProperty]`).
 * Filtering the relationship itself has no meaning to the server, so a missing `.subProperty`
 * prefix is an error rather than a silently empty result.
 */
function translateRelationshipColumnFilter(
	key: string,
	rawValue: string,
	relationshipInfo: RelationshipAttributeInfo,
): SearchCondition {
	const match = rawValue.match(/^\s*\.([^.\s]+)\s*(.*)$/);
	if (!match) {
		throw new Error(
			`Filter ${key} on a property of ${relationshipInfo.relatedTableName}, e.g. ".${relationshipInfo.relatedPrimaryKey} value".`,
		);
	}
	const [, subProperty, rest] = match;
	const subAttribute = relationshipInfo.relatedAttributes.find((related) => related.attribute === subProperty);
	const condition = translateColumnFilterToSearchCondition(subProperty, rest, subAttribute);
	if (subProperty === relationshipInfo.relatedPrimaryKey && relationshipInfo.foreignKeyAttribute) {
		// The stored foreign key holds exactly the related primary key: query it directly (uses
		// its index, and works on servers whose operations API can't execute relationship joins).
		return onAttribute(condition, relationshipInfo.foreignKeyAttribute);
	}
	return onAttribute(condition, [key, subProperty]);
}

function onAttribute(
	condition: SearchCondition,
	search_attribute: SearchCondition['search_attribute'],
): SearchCondition {
	const moved = { ...condition, search_attribute };
	if (reparsedOperands.has(condition)) { reparsedOperands.add(moved); }
	return moved;
}

const comparatorEqualityPrefixMappings: Record<string, SearchComparator> = {
	// equals
	'=== ': 'equals',
	'== ': 'eq',
	'equals ': 'equals',
	'equal ': 'equals',
	'eq ': 'eq',

	// not equals
	'!== ': 'not_equal',
	'!= ': 'ne',
	'notequals ': 'not_equal',
	'notequal ': 'not_equal',
	'ne ': 'ne',
};

const comparatorNumericalPrefixMappings: Record<string, SearchComparator> = {
	// greater than
	'>': 'greater_than',
	'g': 'greater_than',
	'gt': 'greater_than',
	'=gt': 'greater_than',
	'greater': 'greater_than',
	'greaterthan': 'greater_than',

	// greater than or equals
	'>=': 'greater_than_equal',
	'ge': 'greater_than_equal',
	'=ge': 'greater_than_equal',
	'gte': 'greater_than_equal',
	'greaterorequal': 'greater_than_equal',
	'greaterthanequal': 'greater_than_equal',
	'greaterthanorequal': 'greater_than_equal',

	// less than
	'<': 'less_than',
	'l': 'less_than',
	'lt': 'less_than',
	'=lt': 'less_than',
	'less': 'less_than',
	'lessthan': 'less_than',

	// less than or equals
	'<=': 'less_than_equal',
	'lte': 'less_than_equal',
	'le': 'less_than_equal',
	'=le': 'less_than_equal',
	'lessorequal': 'less_than_equal',
	'lessthanequal': 'less_than_equal',
	'lessthanorequal': 'less_than_equal',
};

export function parseComparator(value: string): { comparator: SearchComparator; value: string } {
	const lowered = value.toLowerCase();

	// Three accepted prefix shapes:
	//   - symbol-led (>, <, >=, =gt, etc.): no separator needed before the value
	//   - letters-then-symbol (gte=, lt=, etc.): the symbol acts as the separator
	//   - letters-only (lt, gt, greaterthan, etc.): a space or underscore separator is required,
	//     otherwise `LT1` would be ambiguous with values like "LT1" that just happen to start with letters
	const numericalComparator = lowered.match(
		/^ *([>=<]+[a-z]*[_ ]*|[a-z]+[>=<]+[_ ]*|[a-z]+[_ ]+)([\d._:tz-]+) *$/,
	);
	if (numericalComparator) {
		const prefix = numericalComparator[1]
			.replace(/[_ ]+/g, '')
			.replace(/^([a-z]+)=$/g, '$1');
		const number = numericalComparator[2];
		const mappedComparator = comparatorNumericalPrefixMappings[prefix];
		if (mappedComparator) {
			return {
				comparator: mappedComparator,
				value: number,
			};
		}
	}

	for (const equalityPrefix in comparatorEqualityPrefixMappings) {
		if (lowered.startsWith(equalityPrefix)) {
			const equalityComparator = comparatorEqualityPrefixMappings[equalityPrefix];
			return {
				comparator: equalityComparator,
				value: value.slice(equalityPrefix.length),
			};
		}
	}

	// As Harper reads a wildcard `search_value`: `*hn` ends with, `*oh*` contains, `Jo*` starts with. A
	// lone `*` stays a starts-with of nothing, which matches every value.
	if (value.length > 1 && value.startsWith('*')) {
		return value.endsWith('*')
			? { comparator: 'contains', value: value.slice(1, -1) }
			: { comparator: 'ends_with', value: value.slice(1) };
	}
	if (value.endsWith('*')) {
		return {
			comparator: 'starts_with',
			value: value.slice(0, -1),
		};
	}

	return {
		comparator: 'equals',
		value: value,
	};
}
