import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ReactNode, useId } from 'react';

export interface ReportColumn<T> {
	header: string;
	cell: (row: T) => ReactNode;
}

/** One list of a report, under a heading that carries its count, so an empty list still says it was checked. */
export function ReportSection<T>({ title, description, rows, columns, rowKey, empty = 'None.' }: {
	title: string;
	description?: ReactNode;
	rows: T[];
	columns: ReportColumn<T>[];
	rowKey: (row: T, index: number) => string;
	empty?: ReactNode;
}) {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="space-y-2">
			<h3 id={headingId} className="text-base font-medium">
				{title} <span className="font-normal text-muted-foreground">({rows.length})</span>
			</h3>
			{description && <p className="text-sm text-muted-foreground">{description}</p>}
			{rows.length === 0
				? <p className="text-sm text-muted-foreground">{empty}</p>
				: (
					<div className="rounded-md bg-card dark:bg-black-dark">
						<Table>
							<TableHeader>
								<TableRow>
									{columns.map((column) => <TableHead key={column.header}>{column.header}</TableHead>)}
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((row, index) => (
									<TableRow key={rowKey(row, index)}>
										{columns.map((column) => (
											<TableCell key={column.header} className="align-top whitespace-normal break-words">
												{column.cell(row)}
											</TableCell>
										))}
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
		</section>
	);
}

/** A page's own line for a central manager that does not serve the route behind it. */
export function NotServedNotice({ what }: { what: string }) {
	return (
		<p className="text-sm text-muted-foreground">
			This Central Manager does not serve {what} yet.
		</p>
	);
}

export const orDash = (value?: string | number | null) => (value == null || value === '' ? '—' : value);
