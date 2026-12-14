import { columnClass, ColumnLayout, PaddedTable, WrappedText } from '@/components/PaddedTable';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Pager, REPORT_PAGE_SIZE, usePaged } from '@/features/admin/upgrades/components/Pager';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { errorStatus } from '@/lib/errorStatus';
import { ReactNode, useId } from 'react';

export interface ReportColumn<T> extends ColumnLayout {
	header: string;
	cell: (row: T) => ReactNode;
}

/** Column headers a screen reader announces for a column whose header is not shown. */
export const ACTIONS_HEADER = 'Actions';

export function ReportTable<T>({ labelledBy, rows, columns, rowKey, offset = 0 }: {
	labelledBy: string;
	rows: T[];
	columns: ReportColumn<T>[];
	rowKey: (row: T, index: number) => string;
	offset?: number;
}) {
	return (
		<PaddedTable aria-labelledby={labelledBy}>
			<TableHeader>
				<TableRow>
					{columns.map((column) => (
						<TableHead key={column.header} className={column.align === 'end' ? 'text-right' : undefined}>
							{column.header === ACTIONS_HEADER ? <span className="sr-only">{ACTIONS_HEADER}</span> : column.header}
						</TableHead>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((row, index) => (
					<TableRow key={rowKey(row, offset + index)}>
						{columns.map((column) => (
							<TableCell key={column.header} className={columnClass(column)}>
								{column.wrap === 'words' ? <WrappedText>{column.cell(row)}</WrappedText> : column.cell(row)}
							</TableCell>
						))}
					</TableRow>
				))}
			</TableBody>
		</PaddedTable>
	);
}

/**
 * A titled table of report rows, paged over what central manager answered. `window` says which rows it covers, such as
 * the month shown; `empty` says what no rows means for this section.
 */
export function ReportSection<T>({
	id,
	title,
	window,
	description,
	rows,
	columns,
	rowKey,
	empty,
	toolbar,
	view,
	pageSize = REPORT_PAGE_SIZE,
}: {
	id?: string;
	title: string;
	window?: string;
	description?: ReactNode;
	rows: T[];
	columns: ReportColumn<T>[];
	rowKey: (row: T, index: number) => string;
	empty: ReactNode;
	/** Filters shown beside the heading. */
	toolbar?: ReactNode;
	/** Names the filter in force, so changing it goes back to the first page. */
	view?: string;
	pageSize?: number;
}) {
	const headingId = useId();
	const paged = usePaged(rows, pageSize, view);
	return (
		<section id={id} aria-labelledby={headingId} tabIndex={-1} className="scroll-mt-32 space-y-2 outline-none">
			<div className="flex flex-wrap items-end justify-between gap-2">
				<h3 id={headingId} className="text-base font-medium">
					{title}
					{window && (
						<>
							{' · '}
							<span className="font-normal text-muted-foreground">{window}</span>
						</>
					)} <span className="font-normal text-muted-foreground">({rows.length})</span>
				</h3>
				{toolbar}
			</div>
			{description && <p className="text-sm text-muted-foreground">{description}</p>}
			{rows.length === 0
				? <p className="text-sm text-muted-foreground">{empty}</p>
				: (
					<>
						<ReportTable
							labelledBy={headingId}
							rows={paged.visible}
							columns={columns}
							rowKey={rowKey}
							offset={paged.page * paged.pageSize}
						/>
						<Pager label={title} paged={paged} />
					</>
				)}
		</section>
	);
}

export function NotServedNotice({ what }: { what: string }) {
	return (
		<p className="text-sm text-muted-foreground">
			{what.charAt(0).toUpperCase() + what.slice(1)} {what.endsWith('s') ? "aren't" : "isn't"}{' '}
			available on this Central Manager yet.
		</p>
	);
}

interface Refreshable {
	refetch: () => unknown;
	isFetching: boolean;
	dataUpdatedAt: number;
}

/** A refresh that failed over data already shown: say so, say how old it is, and offer to try again. */
export function RefreshFailedNotice({ what, query }: { what: string; query: Refreshable }) {
	return (
		<div role="status" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
			<span>
				Couldn't refresh{' '}
				{what}. Showing what loaded{query.dataUpdatedAt ? ` at ${formatUtc(query.dataUpdatedAt)}` : ''}.
			</span>
			<Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
				{query.isFetching ? 'Retrying…' : 'Retry'}
			</Button>
		</div>
	);
}

export const refusedOutright = (error: unknown) => errorStatus(error) === 403;

/** A report field as text; the reports are cast, not checked, so a field that is not text is shown, not rendered. */
export const orDash = (value?: unknown): string | number =>
	value == null || value === ''
		? '—'
		: typeof value === 'string' || typeof value === 'number'
		? value
		: JSON.stringify(value);
