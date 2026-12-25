import { columnOffer } from '@/features/instance/databases/functions/columnInfo';
import { ownEntry } from '@/features/instance/databases/functions/describedTable';
import type { ExtensionColumn } from '@/features/instance/extensions/manifest';
import type { InstanceAttribute } from '@/integrations/api/api.patch';
import type { SearchCondition, SearchFilter } from '@/integrations/api/instance/database/getSearchByConditions';

export type AttributeMap = Readonly<Record<string, InstanceAttribute>>;

/**
 * The types whose stored values Harper's `contains` matches as the table shows them. It compares text with
 * a value's `toString()` (harper v5.4.6 resources/search.ts:2439). For a Date that is its time in
 * milliseconds (:2612), and a Boolean's "true" or "false" would match most one-letter searches. Any other
 * object never matches (:2609-2613), so a related table's records don't either.
 */
const SEARCHABLE_TYPES: ReadonlySet<string> = new Set([
	'ID',
	'String',
	'Int',
	'Long',
	'Float',
	'BigInt',
	'Any',
]);

function isSearchable(attribute: InstanceAttribute | undefined): boolean {
	if (columnOffer(attribute).filter === 'none') {
		return false;
	}
	const type = attribute?.type === 'array' ? attribute.elements : attribute?.type;
	return type === undefined || SEARCHABLE_TYPES.has(type);
}

/** Formats that draw a stored value as something other than its text, whatever its type. */
const UNSEARCHABLE_FORMATS: ReadonlySet<ExtensionColumn['format']> = new Set(['boolean', 'datetime']);

/**
 * Which of a section's columns a search on the server looks in, and the labels of those it doesn't. Harper
 * refuses a whole search naming an attribute it doesn't know, so an undescribed one is left out. Without a
 * description at all only a column's format can rule it out, and Harper's refusal says what it couldn't search.
 */
export function searchedColumns(
	columns: readonly ExtensionColumn[],
	attributes: AttributeMap | undefined,
): { attributes: string[]; notSearched: string[] } {
	const searched = columns.filter((column) =>
		!UNSEARCHABLE_FORMATS.has(column.format)
		&& (!attributes || isSearchable(ownEntry(attributes, column.attribute)))
	);
	return {
		attributes: [...new Set(searched.map((column) => column.attribute))],
		notSearched: columns.filter((column) => !searched.includes(column)).map((column) => column.label),
	};
}

/** Records holding `text` in any of `attributes`. Harper refuses an `or` of a single condition. */
export function containsAnywhere(attributes: readonly string[], text: string): SearchFilter[] {
	const conditions = attributes.map((attribute): SearchCondition => ({
		search_attribute: attribute,
		search_type: 'contains',
		search_value: text,
	}));
	return conditions.length > 1 ? [{ operator: 'or', conditions }] : conditions;
}

/** Whether Harper can sort by the attribute from an index, rather than read and sort every record for each page. */
export function isSortable(attributes: AttributeMap | undefined, attribute: string): boolean {
	return columnOffer(ownEntry(attributes, attribute)).sortable;
}

/**
 * Whether sorting by the attribute can leave records out: Harper walks its index from just above null
 * (harper v5.4.6 resources/search.ts:1264, 1367-1374), so a record without a value isn't in the answer.
 */
export function sortSkipsRecords(
	attributes: AttributeMap | undefined,
	attribute: string,
	primaryKey: string,
): boolean {
	const described = ownEntry(attributes, attribute);
	return described !== undefined && attribute !== primaryKey && described.nullable !== false;
}
