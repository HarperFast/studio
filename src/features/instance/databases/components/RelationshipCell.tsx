import { Badge } from '@/components/ui/badge';
import { exactText } from '@/features/instance/databases/functions/formatCellValue';
import { isRoundedNumberKey } from '@/features/instance/databases/functions/isRoundedNumberKey';
import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import type { RecordEncoding } from '@/integrations/api/instance/database/recordEncoding';
import { onClickStopPropagation } from '@/lib/onClickStopPropagation';
import { buildAbsoluteLinkToDatabasePage } from '@/lib/urls/buildAbsoluteLinkToDatabasePage';
import { Link, useParams } from '@tanstack/react-router';

const MAX_CHIPS = 3;

const ROUNDED_KEY_TITLE =
	'A whole number past 2^53, which the table list may have rounded, so a link could open a different record.';

/** The app's link blue (readable in both themes, unlike the near-background primary purple). */
const linkChipClassName = 'text-blue dark:text-blue-300 border-blue/40 dark:border-blue-300/40 '
	+ '[a&]:hover:bg-blue/10 [a&]:hover:underline';

/**
 * Primary key values of the related records inside a resolved relationship cell value.
 * Browse queries resolve relationship attributes to `{ [relatedPrimaryKey]: value }`
 * (or an array of those for to-many); older servers may leave the value null/undefined.
 */
export function relationshipKeyValues(value: unknown, info: RelationshipAttributeInfo): unknown[] {
	const records = Array.isArray(value) ? value : value == null ? [] : [value];
	return records
		.map((record) =>
			record !== null && typeof record === 'object'
				? (record as Record<string, unknown>)[info.relatedPrimaryKey]
				: record
		)
		.filter((keyValue) => keyValue != null);
}

export function RelationshipCell({
	value,
	record,
	primaryKey,
	info,
	pageEncoding = 'json',
}: {
	value: unknown;
	/** The full row, for the stored foreign key and the primary key (reverse-key links). */
	record?: Record<string, unknown>;
	primaryKey?: string;
	info: RelationshipAttributeInfo;
	/** How the row's page was read: a JSON page may have rounded a key past 2^53 to its neighbour's. */
	pageEncoding?: RecordEncoding;
}) {
	const rounded = (key: unknown) => pageEncoding === 'json' && isRoundedNumberKey(key);
	const params: { organizationId?: string; clusterId?: string; instanceId?: string; databaseName?: string } = useParams(
		{ strict: false },
	);
	const rowKeyValue = primaryKey ? record?.[primaryKey] : undefined;
	let keyValues = relationshipKeyValues(value, info);
	if (!keyValues.length && info.foreignKeyAttribute && record) {
		// Unresolved by the server, but the stored foreign key holds the related key(s) directly.
		keyValues = relationshipKeyValues(record[info.foreignKeyAttribute], info);
	}
	const relatedTableLink = buildAbsoluteLinkToDatabasePage({ ...params, tableName: info.relatedTableName });
	// Filter on the related table's own key pointing back at this row: all related records at once.
	const rowKeyText = rowKeyValue != null && !rounded(rowKeyValue) ? exactText(rowKeyValue) : undefined;
	const reverseSearch = info.reverseForeignKey && rowKeyText !== undefined
		? { filters: { [info.reverseForeignKey]: rowKeyText } }
		: undefined;

	if (!keyValues.length) {
		// Unresolved (legacy attribute registries, or servers that don't resolve relationships):
		// without values, the reverse key is still enough to link to the related records.
		if (!reverseSearch) {
			return <span className="text-muted-foreground">&mdash;</span>;
		}
		return (
			<Badge variant="outline" className={linkChipClassName} asChild>
				<Link
					to={relatedTableLink}
					search={reverseSearch}
					onClick={onClickStopPropagation}
					title={`${info.relatedTableName} where ${info.reverseForeignKey} = ${rowKeyText}`}
				>
					{info.relatedTableName} &rarr;
				</Link>
			</Badge>
		);
	}
	const overflow = keyValues.length - MAX_CHIPS;
	return (
		<span className="inline-flex gap-1 items-center">
			{keyValues.slice(0, MAX_CHIPS).map((keyValue, index) => {
				const keyText = exactText(keyValue);
				if (rounded(keyValue)) {
					return <Badge key={index} variant="outline" title={ROUNDED_KEY_TITLE}>{keyText}</Badge>;
				}
				return (
					<Badge key={index} variant="outline" className={linkChipClassName} asChild>
						<Link
							to={relatedTableLink}
							search={{ filters: { [info.relatedPrimaryKey]: keyText } }}
							onClick={onClickStopPropagation}
							title={`${info.relatedTableName} where ${info.relatedPrimaryKey} = ${keyText}`}
						>
							{keyText}
						</Link>
					</Badge>
				);
			})}
			{overflow > 0 && (reverseSearch
				? (
					<Link
						to={relatedTableLink}
						search={reverseSearch}
						onClick={onClickStopPropagation}
						className="text-blue dark:text-blue-300 hover:underline text-xs whitespace-nowrap"
						title={`${info.relatedTableName} where ${info.reverseForeignKey} = ${rowKeyText}`}
					>
						+{overflow} more
					</Link>
				)
				: <span className="text-muted-foreground text-xs whitespace-nowrap">+{overflow} more</span>)}
		</span>
	);
}
