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
import { postOperation, readListFallingBackToJson, type RecordEncoding, recordEncodingFor } from './recordEncoding';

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

const filterIdentities = new WeakMap<readonly SearchFilter[], string>();

/**
 * Filters as one JSON-safe string, for a query key or a result-set key: `5n`, `5` and `'5'` stay distinct, and a
 * BigInt doesn't throw as it would in `JSON.stringify`. Kept per array, since it is asked for on every render.
 */
export function searchFiltersIdentity(filters: readonly SearchFilter[]): string {
	let identity = filterIdentities.get(filters);
	if (identity === undefined) {
		identity = JSON.stringify(
			filters,
			(_, value: unknown) =>
				typeof value === 'bigint' ? `b:${value}` : typeof value === 'string' ? `s:${value}` : value,
		);
		filterIdentities.set(filters, identity);
	}
	return identity;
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
			conditions && searchFiltersIdentity(conditions),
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
	if (encoding === 'cbor') {
		return postOperation<T[]>(instanceClient, body, 'cbor', { timeout: 0 });
	}
	if (holdsBigInt(body.conditions)) {
		if (recordEncodingFor(instanceClient) === 'json') {
			return Promise.reject(new Error(BIGINT_OVER_JSON));
		}
		// A JSON body would round the BigInt; the answer stays JSON, as a list holding a Blob needs (harper#127).
		return postOperation<T[]>(instanceClient, body, 'cbor', {
			timeout: 0,
			answer: responseType === 'text' ? 'text' : 'json',
		});
	}
	return instanceClient.post<T[]>('/', body, { timeout: 0, responseType });
}

const BIGINT_OVER_JSON = "This connection sends searches as JSON, which can't hold an integer this large exactly.";

// A JSON-tab value can be any JSON, so a BigInt may sit inside an object as well as an array. Conditions come from
// JSON or the builder, so they hold no cycles.
function holdsBigInt(value: unknown): boolean {
	if (typeof value === 'bigint') {
		return true;
	}
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index++) {
			if (holdsBigInt(value[index])) {
				return true;
			}
		}
		return false;
	}
	for (const key in value) {
		if (Object.hasOwn(value, key) && holdsBigInt((value as Record<string, unknown>)[key])) {
			return true;
		}
	}
	return false;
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
	encoding: RecordEncoding = 'json',
): SearchCondition[] {
	const split = rawValues.split(/ & /);
	return split.map(rawValue =>
		translateColumnFilterToSearchCondition(key, rawValue, attribute, relationshipInfo, encoding)
	);
}

export function translateColumnFilterToSearchCondition(
	key: string,
	rawValue: string,
	attribute: InstanceAttribute | undefined,
	relationshipInfo?: RelationshipAttributeInfo,
	encoding: RecordEncoding = 'json',
): SearchCondition {
	if (!rawValue.startsWith(key)) {
		return translateFilterValue(key, rawValue, attribute, relationshipInfo, encoding);
	}
	// The grid reads a value that starts with the column's name without it: `nameplate` in `name` filters on `plate`.
	const condition = translateFilterValue(key, rawValue.substring(key.length), attribute, relationshipInfo, encoding);
	reparsedOperands.add(condition);
	return condition;
}

function translateFilterValue(
	key: string,
	rawValue: string,
	attribute: InstanceAttribute | undefined,
	relationshipInfo: RelationshipAttributeInfo | undefined,
	encoding: RecordEncoding,
): SearchCondition {
	if (relationshipInfo) {
		return translateRelationshipColumnFilter(key, rawValue, relationshipInfo, encoding);
	}
	const { comparator, value } = parseComparator(rawValue);
	const condition: SearchCondition = {
		search_attribute: key,
		search_type: comparator,
		search_value: castFilterValue(value, attribute, encoding),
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
			return integerAsTyped(typed, cast);
		case 'Float':
			return parsedAsTyped(typed, cast as number, false);
		case 'Boolean':
			return isKnownBooleanTypedValue(typed);
		default:
			return true;
	}
}

// An integer column reads `1e3` as 1000, so a decimal or exponent spelling is as typed when it writes exactly the
// integer sent.
function integerAsTyped(typed: string, cast: unknown): boolean {
	const literal = typed.trim();
	if (/^[+-]?\d+$/.test(literal)) {
		return true;
	}
	const isInteger = typeof cast === 'bigint' || (typeof cast === 'number' && Number.isInteger(cast));
	if (!isInteger || !DECIMAL.test(literal) || !Number.isFinite(parseFloat(literal))) {
		return false;
	}
	const written = decimalInteger(literal);
	return !!written && !written.cut && BigInt(cast) === written.integer;
}

/**
 * A filter's text as the value Harper should match. `encoding` is the connection's (`recordEncodingFor`), not the
 * list's: a BigInt goes out in a CBOR request whatever encoding the answer comes back in.
 */
export function castFilterValue(
	value: string,
	attribute: InstanceAttribute | undefined,
	encoding: RecordEncoding = 'json',
): unknown {
	switch (attribute?.type) {
		case 'ID':
		case 'String':
		case 'Blob':
		case 'Bytes':
			return value;
		case 'Int':
		case 'BigInt':
		case 'Long': {
			// Int and BigInt take the leading integer (`12.7` is 12), but all of an exponent's (`1e3` is 1000); a Long with a
			// decimal or an exponent is a double, if exact.
			const spelled = value.trim();
			if (attribute.type !== 'Long' && /e/i.test(spelled) && DECIMAL.test(spelled)) {
				if (!Number.isFinite(parseFloat(spelled))) {
					throw new Error(`${spelled} is too large to read from an exponent. Enter its digits instead.`);
				}
				return castInteger(String(decimalInteger(spelled)!.integer), attribute.type, encoding);
			}
			const leading = /^\s*([+-]?\d+)([.eE]?)/.exec(value);
			if (leading && !(attribute.type === 'Long' && leading[2])) {
				return castInteger(leading[1], attribute.type, encoding);
			}
			if (attribute.type !== 'Long') {
				throw new Error(`${value} does not appear to be a valid number.`);
			}
			return castLargeDecimal(value, castFloat(value), 'Long', encoding);
		}
		case 'Float':
			return castFloat(value);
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
			if (typeof cast === 'number' && /^\s*[+-]?\d+\s*$/.test(value)) {
				return castInteger(value.trim(), 'Any', encoding);
			}
			if (typeof cast === 'number' && Number.isFinite(cast)) {
				return castLargeDecimal(value, cast, 'Any', encoding);
			}
			return typeof cast === 'number' && !Number.isFinite(cast) ? value : cast;
		}
	}
}

function castFloat(value: string): number {
	const parsed = parseFloat(value);
	if (!Number.isFinite(parsed)) {
		throw new Error(`${value} does not appear to be a valid number.`);
	}
	return parsed;
}

const LARGEST_EXACT_INTEGER = 2n ** 53n;

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/** The integer a decimal or exponent spelling writes, cut toward zero. Only for a finite number: `1e999999` would hang. */
function decimalInteger(text: string): { integer: bigint; cut: boolean } | undefined {
	const [, sign, whole, fraction = '', exponent = '0'] = DECIMAL.exec(text) ?? [];
	if (whole === undefined) {
		return undefined;
	}
	const digits = (whole + fraction).replace(/^0+/, '');
	if (!digits) {
		// A finite parse bounds the exponent only when there are digits to scale: `0e9999999` is 0.
		return { integer: 0n, cut: false };
	}
	const shift = Number(exponent) - fraction.length;
	if (shift >= 0) {
		return { integer: BigInt(sign + digits) * 10n ** BigInt(shift), cut: false };
	}
	return { integer: BigInt(sign + (digits.slice(0, shift) || '0')), cut: !/^0*$/.test(digits.slice(shift)) };
}

/**
 * A decimal or exponent spelling of a finite number from 2^53 up, where every double is an integer: its double
 * `value` only when that is exactly the number written (`1e23` is not), otherwise the integer written, or `null` for
 * a fraction, which no double holds.
 */
export function readLargeDecimal(text: string, value: number): number | bigint | null {
	const written = decimalInteger(text);
	if (!written || written.cut) {
		return null;
	}
	return BigInt(value) === written.integer ? value : written.integer;
}

export function tooPrecise(text: string): string {
	return `${text} can't be searched exactly: a number keeps about 16 digits.`;
}

function castLargeDecimal(
	text: string,
	value: number,
	type: 'Long' | 'Any',
	encoding: RecordEncoding,
): number | bigint {
	if (Math.abs(value) < 2 ** 53) {
		return value;
	}
	const read = readLargeDecimal(text.trim(), value);
	if (read === null) {
		throw new Error(tooPrecise(text.trim()));
	}
	return typeof read === 'bigint' ? castInteger(String(read), type, encoding) : read;
}

/**
 * An integer as Harper should match it, never a different one. Within ±2^53 every integer is a double. Past it, a
 * BigInt or untyped column takes a BigInt over CBOR, and over JSON only an integer a double holds exactly (`2 ** 55`,
 * which Harper's JSON parse reads back as itself); Harper refuses a BigInt for an Int or a Long (400, "expecting
 * Long"), so those take only the exact double.
 */
function castInteger(
	digits: string,
	type: 'Int' | 'Long' | 'BigInt' | 'Any',
	encoding: RecordEncoding,
): number | bigint {
	const integer = BigInt(digits);
	const asNumber = Number(integer);
	const exact = Number.isFinite(asNumber) && BigInt(asNumber) === integer;
	const takesBigInt = type === 'BigInt' || type === 'Any';
	if (takesBigInt && encoding === 'cbor' && (integer > LARGEST_EXACT_INTEGER || integer < -LARGEST_EXACT_INTEGER)) {
		return integer;
	}
	if (exact) {
		return asNumber;
	}
	throw new Error(
		takesBigInt
			? inexactOverJson(integer, asNumber)
			: `A${
				type === 'Int' ? 'n' : ''
			} ${type} column can't be searched for ${integer} exactly: Harper takes only a number there, and ${
				asNumberText(asNumber)
			}.`,
	);
}

export function inexactOverJson(integer: bigint, asNumber: number): string {
	return `${integer} can't be searched exactly over this connection, which sends searches as JSON: ${
		asNumberText(asNumber)
	}.`;
}

function asNumberText(asNumber: number): string {
	return Number.isFinite(asNumber) ? `as a number it becomes ${BigInt(asNumber)}` : "a number can't hold it";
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
	encoding: RecordEncoding,
): SearchCondition {
	const match = rawValue.match(/^\s*\.([^.\s]+)\s*(.*)$/);
	if (!match) {
		throw new Error(
			`Filter ${key} on a property of ${relationshipInfo.relatedTableName}, e.g. ".${relationshipInfo.relatedPrimaryKey} value".`,
		);
	}
	const [, subProperty, rest] = match;
	const subAttribute = relationshipInfo.relatedAttributes.find((related) => related.attribute === subProperty);
	const condition = translateColumnFilterToSearchCondition(subProperty, rest, subAttribute, undefined, encoding);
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
