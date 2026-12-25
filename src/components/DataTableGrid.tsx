import { Loading } from '@/components/Loading';
import { Table, TableBody, TableCell, TableHeader, TableHeadSortable, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import type { Row, Table as StudioTable } from '@/lib/table';
import { flexRender, type RowData } from '@tanstack/react-table';

interface DataTableGridProps<TData extends RowData> {
	table: StudioTable<TData>;
	isFetching?: boolean;
	/** The rows are the last page's, kept on screen while the one asked for loads, so they are dimmed and can't be opened. */
	isStale?: boolean;
	onRowClick?: (row: Row<TData>) => void;
	onColumnClick?: (accessorKey: string, isAscending: boolean) => void;
}

/** A table's headers and rows, however it was searched, sorted and paged. */
export function DataTableGrid<TData extends RowData>(
	{ table, isFetching, isStale, onRowClick, onColumnClick }: DataTableGridProps<TData>,
) {
	const { rows } = table.getRowModel();
	const openRow = isStale ? undefined : onRowClick;
	return (
		<Table
			containerClassName="rounded-md border border-border dark:border-grey-700 bg-card dark:bg-black-dark"
			aria-busy={isStale || undefined}
		>
			<TableHeader>
				{table.getHeaderGroups().map((headerGroup) => (
					<TableRow key={headerGroup.id} className="border-none">
						{headerGroup.headers.map((header) => (
							<TableHeadSortable key={header.id} header={header} onColumnClick={onColumnClick} />
						))}
					</TableRow>
				))}
			</TableHeader>
			<TableBody className={cn('bg-background dark:bg-black', isStale && 'opacity-50')}>
				{rows.length
					? (rows.map((row) => (
						<TableRow
							key={row.id}
							data-state={row.getIsSelected() && 'selected'}
							onClick={() => openRow?.(row)}
							className={cn('hover:bg-muted/10 data-[state=selected]:bg-muted', openRow && 'cursor-pointer')}
						>
							{row.getVisibleCells().map((cell) => (
								<TableCell
									key={cell.id}
									className="py-2 px-2 overflow-x-hidden max-w-32 text-ellipsis whitespace-nowrap"
									style={{ width: `${cell.column.getSize()}px` }}
								>
									{flexRender(cell.column.columnDef.cell, cell.getContext())}
								</TableCell>
							))}
						</TableRow>
					)))
					: (
						<TableRow>
							<TableCell colSpan={table.getVisibleLeafColumns().length} className="h-24 text-center">
								{isFetching
									? (
										<div>
											<Loading className="p-12" />
										</div>
									)
									: <span>No results.</span>}
							</TableCell>
						</TableRow>
					)}
			</TableBody>
		</Table>
	);
}
