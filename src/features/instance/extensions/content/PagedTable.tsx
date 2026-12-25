import { DataTableGrid } from '@/components/DataTableGrid';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PAGE_SIZE_OPTIONS, TablePagination } from '@/features/instance/databases/components/TablePagination';
import { fullScanAttributes, fullScanQuestion } from '@/features/instance/databases/functions/fullScanFilter';
import { describeReadError, ReadError } from '@/features/instance/extensions/content/ReadError';
import {
	isOutOfDate,
	readAgain,
	refreshOptions,
	tableQueryKey,
} from '@/features/instance/extensions/content/sectionQueries';
import type {
	ExtensionDataSource,
	ExtensionPageRequest,
	ExtensionRecord,
} from '@/features/instance/extensions/dataSource';
import type { TableSection } from '@/features/instance/extensions/manifest';
import {
	type AttributeMap,
	containsAnywhere,
	isSortable,
	searchedColumns,
	sortSkipsRecords,
} from '@/features/instance/extensions/tableSearch';
import { type SearchFilter, searchFiltersIdentity } from '@/integrations/api/instance/database/getSearchByConditions';
import { keyBy } from '@/lib/keyBy';
import { type ColumnDef, type Row, studioTableFeatures } from '@/lib/table';
import { retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { functionalUpdate, type SortingState, useTable } from '@tanstack/react-table';
import { RefreshCwIcon, SearchIcon } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react';

interface AppliedSearch {
	text: string;
	conditions: SearchFilter[];
}

const orList = new Intl.ListFormat('en', { type: 'disjunction' });

/** The user agreed to one read of every record, so nothing but a write or a click repeats it. */
const SEARCH_OPTIONS = {
	retry: false,
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
	meta: { reportsOwnFailure: true, readsEveryRecord: true },
};

export function PagedTable(
	{ section, dataSource, primaryKey, attributes, columns, searchLabel, onRowClick, children }: {
		section: TableSection;
		dataSource: ExtensionDataSource;
		primaryKey: string;
		attributes: readonly string[];
		columns: ColumnDef<ExtensionRecord>[];
		searchLabel: string;
		onRowClick?: (row: Row<ExtensionRecord>) => void;
		children?: ReactNode;
	},
) {
	const { database, table: tableName } = section;
	const queryClient = useQueryClient();
	const keyOrder = { attribute: primaryKey, descending: false };
	const [text, setText] = useState('');
	const [applied, setApplied] = useState<AppliedSearch>();
	const [question, setQuestion] = useState<AppliedSearch & ReturnType<typeof fullScanQuestion>>();
	const [sort, setSort] = useState<ExtensionPageRequest['sort']>(keyOrder);
	const [pageIndex, setPageIndex] = useState(0);
	const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);

	const description = useQuery({
		queryKey: [dataSource.id, 'extension-table-attributes', database, tableName],
		queryFn: () => dataSource.describeAttributes(database, tableName),
		staleTime: 60_000,
		retry: retryUnlessRejected(),
		meta: { reportsOwnFailure: true },
	});
	const described = useMemo(
		(): AttributeMap | undefined => description.data && keyBy(description.data, 'attribute'),
		[description.data],
	);
	// Kept while the description is read again, when React Query drops its error.
	const [descriptionError, setDescriptionError] = useState(description.error);
	if (description.error && description.error !== descriptionError) {
		setDescriptionError(description.error);
	}
	const searched = useMemo(() => searchedColumns(section.columns, described), [section.columns, described]);
	// A late description can rule out every column. The search goes with them, since the box that clears it does.
	const search = searched.attributes.length > 0 ? applied : undefined;

	const searchKey = search ? searchFiltersIdentity(search.conditions) : null;
	const tablePagesKey = [...tableQueryKey(dataSource, database, tableName), 'page', primaryKey, attributes];
	const pagesKey = [...tablePagesKey, { search: searchKey, sort, pageSize }];
	const pageKey = [...pagesKey, pageIndex];
	const rows = useQuery({
		queryKey: pageKey,
		queryFn: () =>
			dataSource.listPage(database, tableName, primaryKey, attributes, {
				pageIndex,
				pageSize,
				sort,
				conditions: search?.conditions,
			}),
		// Only a turn of the page keeps the last one on screen, dimmed: its rows would be wrong under another order.
		placeholderData: (previous, previousQuery) =>
			previousQuery && hashKey(previousQuery.queryKey.slice(0, -1)) === hashKey(pagesKey) ? previous : undefined,
		staleTime: 60_000,
		retry: retryUnlessRejected(),
		meta: { reportsOwnFailure: true },
		...(search ? SEARCH_OPTIONS : refreshOptions(section.refreshSeconds)),
	});
	// A search is read again only after a write or a Refresh, so until that succeeds its rows may be out of date.
	const isStale = rows.isPlaceholderData || isOutOfDate(queryClient, pageKey)
		|| (!!search && !!rows.data && (rows.fetchStatus !== 'idle' || rows.isError));

	const applySearch = (next: AppliedSearch | undefined) => {
		setApplied(next);
		setPageIndex(0);
	};
	const onSearch = (event: FormEvent) => {
		event.preventDefault();
		const wanted = text.trim();
		const conditions = containsAnywhere(searched.attributes, wanted);
		if (!wanted || searchFiltersIdentity(conditions) === searchKey) {
			return;
		}
		const scans = fullScanAttributes(conditions, described ?? {});
		if (scans.length) {
			setQuestion({ text: wanted, conditions, ...fullScanQuestion(tableName, scans) });
		} else {
			applySearch({ text: wanted, conditions });
		}
	};
	const applySort = (next: ExtensionPageRequest['sort']) => {
		setSort(next);
		setPageIndex(0);
	};

	const grid = useTable({
		features: studioTableFeatures,
		data: rows.data?.records ?? NO_RECORDS,
		columns: useMemo(
			() => columns.map((column) => ({ ...column, enableSorting: isSortable(described, column.id ?? '') })),
			[columns, described],
		),
		manualSorting: true,
		manualPagination: true,
		manualFiltering: true,
		state: { sorting: [{ id: sort.attribute, desc: sort.descending }] },
		onSortingChange: (updater) => {
			const [next] = functionalUpdate<SortingState>(updater, [{ id: sort.attribute, desc: sort.descending }]);
			applySort(next ? { attribute: next.id, descending: next.desc } : keyOrder);
		},
	});

	const isFirstView = pageIndex === 0 && pageSize === PAGE_SIZE_OPTIONS[0] && sort.attribute === primaryKey
		&& !sort.descending;
	const hintId = useId();
	const searchBox = useRef<HTMLInputElement>(null);
	const sortLabel = section.columns.find((column) => column.attribute === sort.attribute)?.label ?? sort.attribute;
	return (
		<>
			<div className="grid gap-1.5 pb-4">
				<div className="flex items-center justify-end gap-2">
					{searched.attributes.length > 0 && (
						<form role="search" onSubmit={onSearch} className="relative mr-auto w-full max-w-xs">
							<SearchIcon
								className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
								aria-hidden="true"
							/>
							<Input
								ref={searchBox}
								type="search"
								aria-label={searchLabel}
								aria-describedby={hintId}
								placeholder={searchLabel}
								className="pl-9"
								// Which columns can be searched isn't known until the table is described.
								disabled={description.isPending && !descriptionError}
								value={text}
								onChange={(event) => {
									setText(event.target.value);
									if (!event.target.value && search) {
										applySearch(undefined);
									}
								}}
							/>
						</form>
					)}
					<Button
						variant="defaultOutline"
						onClick={() => {
							void rows.refetch();
							// Only pages off screen: this key also matches a section with the same first columns, whose search
							// would read every record again.
							void readAgain(queryClient, { queryKey: tablePagesKey, type: 'inactive', refetchType: 'none' });
							if (description.isError) {
								void description.refetch();
							}
						}}
						disabled={rows.isFetching}
					>
						<RefreshCwIcon />
						<span className="hidden lg:inline-block">Refresh</span>
					</Button>
					{children}
				</div>
				<div className="grid gap-1 text-xs text-muted-foreground">
					{searched.attributes.length === 0 && (
						<p>Search isn't available here, because it can't look in {orList.format(searched.notSearched)}.</p>
					)}
					{searched.attributes.length > 0 && (
						<p id={hintId}>
							Press Enter to search. Search is case-sensitive{searched.notSearched.length > 0
								&& ` and doesn't look in ${orList.format(searched.notSearched)}`}.
						</p>
					)}
					{!!descriptionError && !described && (
						<p>
							Studio couldn't read this table's columns, so it can't sort by them, and a search may match dates and
							yes/no values as they are stored, not as they are shown. {describeReadError(descriptionError)}
						</p>
					)}
					<div role="status" className="grid gap-1">
						{search && rows.isFetching && <p>Reading every record to find “{search.text}”…</p>}
						{search && rows.data && !isStale && (
							<p>
								{rows.data.records.length > 0
									? `Showing records that contain “${search.text}”.`
									: `No ${pageIndex > 0 ? 'more ' : ''}matches for “${search.text}”.`}
								{section.refreshSeconds !== undefined
									&& " A search isn't repeated on a timer. Press Refresh to search again."}
							</p>
						)}
						{sortSkipsRecords(described, sort.attribute, primaryKey) && (
							<p>
								Records with no {sortLabel} are left out while the table is sorted by it.{' '}
								<TextButton onClick={() => applySort(keyOrder)}>Include them</TextButton>
							</p>
						)}
					</div>
				</div>
			</div>
			{rows.isError && (
				<div className={rows.data ? 'mb-2' : undefined}>
					<ReadError
						error={rows.error}
						subject={`${search ? 'the matches in ' : ''}${database}.${tableName}`}
						retrying={rows.isFetching}
						onRetry={() => rows.refetch()}
					/>
					{/* The pager and the headers go with the rows, so this is the way back from a choice of theirs that fails. */}
					{!rows.data && !isFirstView && (
						<p className="pt-2 text-xs text-muted-foreground">
							<TextButton
								onClick={() => {
									applySort(keyOrder);
									setPageSize(PAGE_SIZE_OPTIONS[0]);
								}}
							>
								Go back to the first {PAGE_SIZE_OPTIONS[0]} rows
							</TextButton>
						</p>
					)}
				</div>
			)}
			{(!rows.isError || rows.data) && (
				<>
					<DataTableGrid
						table={grid}
						// Offline, a read waits without being fetched, and nothing read isn't nothing found.
						isFetching={rows.isFetching || !rows.data}
						isStale={isStale}
						onRowClick={onRowClick}
					/>
					<TablePagination
						pageIndex={pageIndex}
						pageSize={pageSize}
						uncountedPage={{
							...(!isStale && {
								rowCount: rows.data?.records.length,
								hasNextPage: rows.data?.hasNextPage,
							}),
							isWholeTable: !search,
						}}
						setPageIndex={setPageIndex}
						setPageSize={setPageSize}
					/>
				</>
			)}
			<AlertDialog open={!!question} onOpenChange={(open) => !open && setQuestion(undefined)}>
				{question && (
					<AlertDialogContent
						className="text-popover-foreground"
						// Opened from state, not a trigger, so Radix has nowhere to return focus on its own.
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							searchBox.current?.focus();
						}}
					>
						<AlertDialogHeader>
							<AlertDialogTitle>{question.title}</AlertDialogTitle>
							<AlertDialogDescription>{question.description}</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								onClick={() => applySearch({ text: question.text, conditions: question.conditions })}
							>
								Scan anyway
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
		</>
	);
}

function TextButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" className="underline underline-offset-4 hover:text-foreground" onClick={onClick}>
			{children}
		</button>
	);
}

const NO_RECORDS: ExtensionRecord[] = [];
