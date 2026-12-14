import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { errorStatus } from '@/lib/errorStatus';
import { ReactNode, useId } from 'react';

interface ReportColumn<T> {
	header: string;
	cell: (row: T) => ReactNode;
}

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

export function NotServedNotice({ what }: { what: string }) {
	return (
		<p className="text-sm text-muted-foreground">
			This Central Manager does not serve {what} yet.
		</p>
	);
}

export function RefreshFailedNotice({ what }: { what: string }) {
	return <p className="text-sm text-destructive">Couldn't refresh {what}; showing the last one loaded.</p>;
}

/** A 403 refuses the account, so what was loaded before stops showing; any other failure keeps it, with a note. */
export const refusedOutright = (error: unknown) => errorStatus(error) === 403;

export const orDash = (value?: string | number | null) => (value == null || value === '' ? '—' : value);
