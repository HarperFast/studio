import { RelationshipCell } from '@/features/instance/databases/components/RelationshipCell';
import { ColumnInfo, columnOffer, describeColumn } from '@/features/instance/databases/functions/columnInfo';
import { ExtraRecordAttribute } from '@/features/instance/databases/functions/extraRecordAttributes';
import { filterSyntaxHint } from '@/features/instance/databases/functions/filterSyntaxHint';
import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { summarizeNumberArray } from '@/features/instance/databases/functions/vectorAttributes';
import { InstanceAttribute, InstanceTable } from '@/integrations/api/api.patch';
import { CellContext, ColumnDef } from '@/lib/table';
import { CellData, RowData, TableFeatures } from '@tanstack/react-table';
import { createElement } from 'react';

declare module '@tanstack/react-table' {
	// The type parameters (and their variance annotations) must match the library's own declaration
	// exactly, so they are repeated here even though only the added member matters.
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	interface ColumnMeta<
		in out TFeatures extends TableFeatures,
		in out TData extends RowData,
		TValue extends CellData = CellData,
	> {
		columnInfo?: ColumnInfo;
		/** Set on relationship columns; drives the cell renderer and the sub-property filter UI. */
		relationshipInfo?: RelationshipAttributeInfo;
		/** Set on a filterable column no index covers, whose filter alone reads every record. */
		unindexed?: boolean;
		filterHint?: string;
	}
}

export function formatBrowseDataTableHeader(
	instanceTable?: InstanceTable,
	relationshipInfoMap: Record<string, RelationshipAttributeInfo> = {},
	extraAttributes: readonly ExtraRecordAttribute[] = [],
): {
	dataTableColumns: Array<ColumnDef<Record<string, unknown>>>;
	primaryKey: string;
} {
	if (!instanceTable) {
		return {
			dataTableColumns: [],
			primaryKey: '',
		};
	}
	const primaryKey = browsePrimaryKey(instanceTable);
	const { attributes } = instanceTable;
	const primaryKeyColumns: ColumnDef<Record<string, unknown>>[] = [];
	const sortableColumns: ColumnDef<Record<string, unknown>>[] = [];
	const normalColumns: ColumnDef<Record<string, unknown>>[] = [];
	const extraColumns: ColumnDef<Record<string, unknown>>[] = [];
	const timeColumns: ColumnDef<Record<string, unknown>>[] = [];

	const relationshipCell =
		(info: RelationshipAttributeInfo) => (context: CellContext<Record<string, unknown>, unknown>) =>
			createElement(RelationshipCell, {
				value: context.getValue(),
				record: context.row.original,
				primaryKey,
				info,
			});

	for (let i = attributes.length - 1; i >= 0; i--) {
		const { attribute, type, is_primary_key } = attributes[i];
		const relationshipInfo = Object.hasOwn(relationshipInfoMap, attribute) ? relationshipInfoMap[attribute] : undefined;
		const columnInfo = describeColumn(attribute, attributes[i], relationshipInfo);
		// A filter no index covers asks before it runs (`fullScanAttributes`).
		const offer = columnOffer(attributes[i], relationshipInfo);
		const isUnindexedFilter = offer.filter === 'scan';
		const isPlainFilter = offer.filter === 'index' || isUnindexedFilter;

		const dataTableColumn: ColumnDef<Record<string, unknown>> = {
			header: attribute,
			accessorKey: attribute,
			enableSorting: offer.sortable,
			enableColumnFilter: offer.filter !== 'none',
			size: sizeByAttributeType(type),
			cell: relationshipInfo ? relationshipCell(relationshipInfo) : renderPlainCell,
			meta: relationshipInfo
				? { columnInfo, relationshipInfo }
				: isPlainFilter
				? {
					columnInfo,
					filterHint: filterSyntaxHint(type, isUnindexedFilter),
					unindexed: isUnindexedFilter || undefined,
				}
				: { columnInfo },
		};
		if (is_primary_key) {
			primaryKeyColumns.push(dataTableColumn);
		} else if (isTimeAttribute(attribute)) {
			timeColumns.push(dataTableColumn);
		} else if (dataTableColumn.enableSorting) {
			sortableColumns.push(dataTableColumn);
		} else {
			normalColumns.push(dataTableColumn);
		}
	}

	// Relationships known only from component schemas (Harper 5.1 omits relationship attributes
	// from describe) get a synthesized column: rows carry no value for them, so the cell renders
	// from the stored foreign key or the reverse-key link.
	const describedAttributes = new Set(attributes.map((attribute) => attribute.attribute));
	for (const [attribute, relationshipInfo] of Object.entries(relationshipInfoMap)) {
		if (describedAttributes.has(attribute)) {
			continue;
		}
		const offer = columnOffer(undefined, relationshipInfo);
		normalColumns.push({
			header: attribute,
			accessorKey: attribute,
			enableSorting: offer.sortable,
			enableColumnFilter: offer.filter !== 'none',
			size: sizeByAttributeType('String'),
			cell: relationshipCell(relationshipInfo),
			meta: { columnInfo: describeColumn(attribute, undefined, relationshipInfo), relationshipInfo },
		});
	}

	// Harper refuses an undeclared attribute in a condition or a sort ("unknown attribute"), so these
	// columns only display. The names are arbitrary record keys: an `accessorKey` would read a dotted
	// one as a path, and a row without `toString` would show Object.prototype's.
	for (const { attribute, type } of extraAttributes) {
		if (describedAttributes.has(attribute) || Object.hasOwn(relationshipInfoMap, attribute)) {
			continue;
		}
		(isTimeAttribute(attribute) ? timeColumns : extraColumns).push({
			id: attribute,
			header: attribute,
			accessorFn: (row) => (Object.hasOwn(row, attribute) ? row[attribute] : undefined),
			enableSorting: false,
			enableColumnFilter: false,
			size: sizeByAttributeType(type),
			cell: renderPlainCell,
			meta: { columnInfo: describeColumn(attribute, undefined) },
		});
	}

	return {
		dataTableColumns: [...primaryKeyColumns, ...sortableColumns, ...normalColumns, ...extraColumns, ...timeColumns],
		primaryKey,
	};
}

export function browsePrimaryKey(instanceTable: InstanceTable | undefined): string {
	return instanceTable?.primary_key ?? instanceTable?.hash_attribute ?? '';
}

function isTimeAttribute(attribute: string) {
	return attribute === '__createdtime__' || attribute === '__updatedtime__';
}

/**
 * Default cell: objects and arrays render as JSON instead of the default renderer's
 * `[object Object]`/blank output, booleans render as text (React renders `false` as nothing), and a
 * long array of numbers, such as an embedding, as its length and first few numbers.
 */
function renderPlainCell(context: CellContext<Record<string, unknown>, unknown>) {
	const value = context.getValue();
	if (value == null) {
		return null;
	}
	if (typeof value === 'object') {
		return summarizeNumberArray(value) ?? JSON.stringify(value);
	}
	return String(value);
}

// Default column widths (px). These are just starting points -- every column is resizable, and a
// user's adjustments are persisted per table, so these only need to be reasonable defaults.
function sizeByAttributeType(type: InstanceAttribute['type']) {
	switch (type) {
		case 'Id':
		case 'ID':
			return 220;
		case 'Boolean':
			return 90;
		case 'Int':
		case 'Long':
		case 'Float':
		case 'BigInt':
			return 120;
		case 'Date':
			return 190;
		case 'String':
		default:
			return 200;
	}
}
