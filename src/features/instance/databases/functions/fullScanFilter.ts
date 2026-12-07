import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import {
	isSearchGroup,
	SearchCondition,
	SearchFilter,
	SearchGroup,
} from '@/integrations/api/instance/database/getSearchByConditions';

/** Comparators Harper answers by reading every record, even on an indexed attribute (`resources/search.ts` `searchByIndex`). */
const SCANNING_COMPARATORS: ReadonlySet<SearchCondition['search_type']> = new Set([
	'contains',
	'ends_with',
	'ne',
	'not_equal',
]);

export interface FullScan {
	/** The column filtered, or `column.subProperty` for a relationship join. */
	attribute: string;
	/** Set for a join, which Harper answers by searching the related table. */
	relatedTableName?: string;
}

/**
 * What makes a filter read every record of a table, or nothing when an index can serve it. Harper
 * runs an `and` search from its narrowest condition that an index serves and filters the rest
 * (`resources/Table.ts` `orderConditions`), so one such condition is enough. An `or` reads the
 * union of its branches' searches (`resources/search.ts` `executeConditions`), so it needs every
 * branch served.
 */
export function fullScanAttributes(
	filters: readonly SearchFilter[],
	attributesMap: Readonly<Record<string, InstanceAttribute>>,
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>> = {},
): FullScan[] {
	const scans = groupScans({ operator: 'and', conditions: [...filters] }, attributesMap, relationshipInfoMap);
	return [...new Map(scans.map((scan) => [scan.attribute, scan])).values()];
}

function groupScans(
	group: SearchGroup,
	attributesMap: Readonly<Record<string, InstanceAttribute>>,
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>>,
): FullScan[] {
	const scans: FullScan[] = [];
	for (const filter of group.conditions) {
		const filterScans = isSearchGroup(filter)
			? groupScans(filter, attributesMap, relationshipInfoMap)
			: conditionScans(filter, attributesMap, relationshipInfoMap);
		if (!filterScans.length && group.operator !== 'or') {
			return [];
		}
		scans.push(...filterScans);
	}
	return scans;
}

function conditionScans(
	{ search_attribute: path, search_type: comparator }: SearchCondition,
	attributesMap: Readonly<Record<string, InstanceAttribute>>,
	relationshipInfoMap: Readonly<Record<string, RelationshipAttributeInfo>>,
): FullScan[] {
	const segments = Array.isArray(path) ? path : [path];
	const [name, subProperty] = segments;
	const info = segments.length === 2 && Object.hasOwn(relationshipInfoMap, name)
		? relationshipInfoMap[name]
		: undefined;
	// Only a column or a one-hop join is judged; a longer path, or a nested property of a plain
	// column, is filtered record by record.
	const attribute = segments.length === 1
		? (Object.hasOwn(attributesMap, name) ? attributesMap[name] : undefined)
		: info?.relatedAttributes.find((related) => related.attribute === subProperty);
	if ((attribute?.is_primary_key || attribute?.indexed) && !SCANNING_COMPARATORS.has(comparator)) {
		return [];
	}
	return [{ attribute: segments.join('.'), relatedTableName: info?.relatedTableName }];
}

export function fullScanQuestion(
	tableName: string,
	scans: readonly FullScan[],
): { title: string; description: string } {
	const attributes = scans.map(({ attribute }) => `"${attribute}"`).join(', ');
	const tables = [...new Set(scans.map((scan) => scan.relatedTableName ?? tableName))]
		.map((name) => `"${name}"`)
		.join(' and ');
	return {
		title: `Scan every record in ${tables}?`,
		description:
			`No index can answer this filter on ${attributes}, so Harper will read every record in ${tables} to find the matches. On a large table that can take a long time and slow the server down for everyone using it.`,
	};
}
