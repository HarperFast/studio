import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { isHnswIndexed } from '@/features/instance/databases/functions/vectorAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';

export interface ColumnInfo {
	name: string;
	/** As a schema file writes it (`String`, `[String]`, `Owner`, `[Track]`); absent when nothing declares one. */
	type?: string;
	notes: string[];
}

// A filter value is text; it can't describe binary content.
const UNFILTERABLE_TYPES: ReadonlySet<string> = new Set(['Blob', 'Bytes']);

/** What the grid lets a column do. A relationship filter is a join on the related table's property. */
export interface ColumnOffer {
	sortable: boolean;
	filter: 'index' | 'scan' | 'join' | 'none';
}

/** The one place a browse column's sort and filter are decided, so its hover text can't disagree. */
export function columnOffer(
	attribute: InstanceAttribute | undefined,
	relationshipInfo?: RelationshipAttributeInfo,
): ColumnOffer {
	const isVectorIndex = isHnswIndexed(attribute?.indexed);
	const isIndexed = Boolean(attribute?.is_primary_key || attribute?.indexed) && !isVectorIndex;
	if (relationshipInfo) {
		return { sortable: isIndexed, filter: 'join' };
	}
	if (!attribute) {
		return { sortable: false, filter: 'none' };
	}
	if (isIndexed) {
		return { sortable: true, filter: 'index' };
	}
	if (isVectorIndex || UNFILTERABLE_TYPES.has(attribute.type ?? '')) {
		return { sortable: false, filter: 'none' };
	}
	return { sortable: false, filter: 'scan' };
}

const UNDECLARED_NOTE =
	'Not declared in the schema. Records on this page carry it, so Harper can’t filter or sort by it.';

/**
 * A column's declared shape, read from describe and the relationship map. Relationships come first
 * because Harper 5.1 describes none, so a relationship column often has no attribute at all.
 */
export function describeColumn(
	name: string,
	attribute: InstanceAttribute | undefined,
	relationshipInfo?: RelationshipAttributeInfo,
): ColumnInfo {
	const offer = columnOffer(attribute, relationshipInfo);
	if (relationshipInfo) {
		const { relatedTableName, relatedPrimaryKey, isToMany, foreignKeyAttribute, reverseForeignKey } = relationshipInfo;
		const notes = [`Relationship to ${isToMany ? 'many' : 'one'} ${relatedTableName} record${isToMany ? 's' : ''}`];
		if (foreignKeyAttribute) {
			notes.push(`Holds the ${relatedTableName} key${isToMany ? 's' : ''} in ${foreignKeyAttribute}`);
		} else if (reverseForeignKey) {
			notes.push(`Found by ${relatedTableName}.${reverseForeignKey}`);
		}
		notes.push('Read-only: resolved when read, never stored');
		notes.push(
			`Filter by a ${relatedTableName} property (.${relatedPrimaryKey} value)${
				offer.sortable ? ', or sort' : '; no sort'
			}`,
		);
		return { name, type: isToMany ? `[${relatedTableName}]` : relatedTableName, notes };
	}
	if (!attribute) {
		return { name, notes: [UNDECLARED_NOTE] };
	}
	const notes: string[] = [];
	if (attribute.is_primary_key) {
		notes.push('Primary key');
	}
	if (attribute.computed) {
		notes.push('Computed: read-only, derived when read');
	}
	if (attribute.embed?.source) {
		const { source, model } = attribute.embed;
		notes.push(`Embedded from ${source}${model ? ` with ${model}` : ''}`);
	}
	if (offer.filter === 'index') {
		notes.push('Indexed: sortable, and most filters use the index');
	} else if (offer.filter === 'scan') {
		notes.push('Not indexed: no sort, and a filter reads every record');
	} else if (isHnswIndexed(attribute.indexed)) {
		notes.push('Vector index: searched by distance, so no filter or sort');
	} else {
		notes.push('Not indexed: no filter or sort');
	}
	if (attribute.nullable === false) {
		notes.push('Required');
	}
	return { name, type: declaredType(attribute), notes };
}

function declaredType({ type, elements }: InstanceAttribute): string | undefined {
	if (type === 'array') {
		return `[${elements ?? 'Any'}]`;
	}
	return type;
}
