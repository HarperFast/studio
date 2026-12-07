'use client';

import { ColumnDef, studioTableFeatures } from '@/lib/table';
import { flexRender, RowData, SortingState, useTable } from '@tanstack/react-table';
import { Fragment, ReactNode, useState } from 'react';

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableSortButton } from '@/components/ui/table';

interface DataTableProps<TData extends RowData> {
	columns: ColumnDef<TData>[];
	data: TData[];
	/** Optionally wrap each rendered row, e.g. with a right-click context menu. */
	renderRowWrapper?: (rowData: TData, row: ReactNode) => ReactNode;
	/** Shown in place of the rows when `data` is empty. */
	emptyMessage?: ReactNode;
	/** Keys rows by identity rather than position, so a row keeps its own state when `data` is filtered. */
	getRowId?: (rowData: TData) => string;
}

/**
 * Sorts on the client by any column that sets `enableSorting: true`; the rest stay plain headers. A header click
 * cycles that column through ascending, descending (numbers start descending) and back to `data`'s own order.
 */
export function DataTable<TData extends RowData>(
	{ columns, data, renderRowWrapper, emptyMessage = 'No results.', getRowId }: DataTableProps<TData>,
) {
	const [sorting, setSorting] = useState<SortingState>([]);
	const table = useTable({
		features: studioTableFeatures,
		data,
		columns,
		...(getRowId && { getRowId: (rowData: TData) => getRowId(rowData) }),
		state: { sorting },
		onSortingChange: setSorting,
	});

	return (
		<div className="bg-card dark:bg-black-dark rounded-md">
			<Table>
				<TableHeader>
					{table.getHeaderGroups().map((headerGroup) => (
						<TableRow key={headerGroup.id} className="border-none">
							{headerGroup.headers.map((header) => {
								const sortable = header.column.columnDef.enableSorting === true && !header.isPlaceholder;
								const sorted = header.column.getIsSorted();
								const content = header.isPlaceholder
									? null
									: flexRender(header.column.columnDef.header, header.getContext());
								return (
									<TableHead
										key={header.id}
										className={sortable ? 'px-1 py-4' : 'p-4'}
										style={{ width: `${header.getSize()}%` }}
										aria-sort={sortable
											? sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'
											: undefined}
									>
										{sortable
											? (
												<TableSortButton
													header={header}
													onClick={header.column.getToggleSortingHandler()}
													className="px-3"
												>
													{content}
												</TableSortButton>
											)
											: content}
									</TableHead>
								);
							})}
						</TableRow>
					))}
				</TableHeader>
				<TableBody className="bg-background dark:bg-black">
					{table.getRowModel().rows?.length
						? (
							table.getRowModel().rows.map((row) => {
								const rowElement = (
									<TableRow
										data-state={row.getIsSelected() && 'selected'}
										className="hover:bg-muted/10 data-[state=selected]:bg-muted"
									>
										{row.getVisibleCells().map((cell) => (
											<TableCell key={cell.id} className="p-4" style={{ width: `${cell.column.getSize()}%` }}>
												{flexRender(cell.column.columnDef.cell, cell.getContext())}
											</TableCell>
										))}
									</TableRow>
								);
								return (
									<Fragment key={row.id}>
										{renderRowWrapper ? renderRowWrapper(row.original, rowElement) : rowElement}
									</Fragment>
								);
							})
						)
						: (
							<TableRow>
								<TableCell colSpan={columns.length} className="h-24 text-center">
									{emptyMessage}
								</TableCell>
							</TableRow>
						)}
				</TableBody>
			</Table>
		</div>
	);
}
