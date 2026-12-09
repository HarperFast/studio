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
import { buttonVariants } from '@/components/ui/buttonVariants';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdownMenu';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { SchemaFileLink } from '@/features/instance/databases/components/SchemaFileLink';
import {
	declaredRelationships,
	describedDatabase,
	describedTable,
	describedTableNames,
} from '@/features/instance/databases/functions/describedTable';
import {
	ExtraRecordAttribute,
	extraRecordAttributes,
	sameExtraRecordAttributes,
} from '@/features/instance/databases/functions/extraRecordAttributes';
import { describeSearchFilters, filterFields } from '@/features/instance/databases/functions/filterTree';
import {
	browsePrimaryKey,
	formatBrowseDataTableHeader,
} from '@/features/instance/databases/functions/formatBrowseDataTableHeader';
import { FullScan, fullScanAttributes, fullScanQuestion } from '@/features/instance/databases/functions/fullScanFilter';
import { randomizableAttributes } from '@/features/instance/databases/functions/generateRandomRecords';
import { isExactCompositeKey } from '@/features/instance/databases/functions/isCompositeKey';
import { isRoundedNumberKey } from '@/features/instance/databases/functions/isRoundedNumberKey';
import { LastPageProof, lastPageProofHolds } from '@/features/instance/databases/functions/lastPageProof';
import { listEncodingFor } from '@/features/instance/databases/functions/listEncodingFor';
import {
	judgeDeleteReadBack,
	judgeMergeReadBack,
	judgeReplaceReadBack,
	SERVER_OWNED_ATTRIBUTES,
} from '@/features/instance/databases/functions/readBackVerdict';
import {
	buildSyntheticGetAttributes,
	collapsedForeignKeyNames,
	getRelationshipInfoMap,
	syntheticAttributeNames,
} from '@/features/instance/databases/functions/relationshipAttributes';
import { getSchemaRelationshipsQueryOptions } from '@/features/instance/databases/functions/schemaRelationships';
import {
	similarRecordsSeed,
	textSearchableVectors,
	vectorAttributes,
	vectorFilterAttribute,
} from '@/features/instance/databases/functions/vectorAttributes';
import { TableExportFormat, useExportTable } from '@/features/instance/databases/hooks/useExportTable';
import { useSchemaFileLinks } from '@/features/instance/databases/hooks/useSchemaFileLinks';
import { EditTableRowModal, RecordNavigation } from '@/features/instance/databases/modals/EditTableRowModal';
import { recordShapeError } from '@/features/instance/databases/modals/recordEditorJson';
import { useStaffPermission } from '@/hooks/useAuth';
import { useEffectedState } from '@/hooks/useEffectedState';
import { useInstanceOperationAccess } from '@/hooks/useInstanceOperationPermission';
import {
	useInstanceBrowseManagePermission,
	useInstanceImportCapabilities,
	useInstanceImportDataPermission,
	useInstanceSchemaTablePermission,
	useInstanceSchemaTableReadDenied,
	useInstanceTableInvalidatePermission,
	useInstanceTablePutPermission,
} from '@/hooks/usePermissions';
import { useRefreshClick } from '@/hooks/useRefreshClick';
import { useSessionStorage } from '@/hooks/useSessionStorage';
import { useToggler } from '@/hooks/useToggler';
import { InstanceDatabaseMap } from '@/integrations/api/api.patch';
import { useCleanupOrphanBlobsMutation } from '@/integrations/api/instance/database/cleanupOrphanBlobs';
import {
	describeIncompleteDelete,
	useDeleteTableRecords,
	useTableDeletePending,
} from '@/integrations/api/instance/database/deleteTableRecords';
import { getDescribeTableQueryOptions } from '@/integrations/api/instance/database/getDescribeTable';
import {
	getSearchByConditionsOptions,
	SearchCondition,
	SearchFilter,
	searchFilterLeaves,
	translateColumnFilterToSearchConditions,
} from '@/integrations/api/instance/database/getSearchByConditions';
import { getSearchByIdOptions, searchByIdInvalidationKey } from '@/integrations/api/instance/database/getSearchById';
import { getSearchByValueOptions } from '@/integrations/api/instance/database/getSearchByValue';
import { getTableRecordCountQueryOptions } from '@/integrations/api/instance/database/getTableRecordCount';
import { IncompleteWrite } from '@/integrations/api/instance/database/incompleteWrite';
import {
	invalidateConditionsFor,
	type InvalidateFilter,
	invalidateFilterLeaves,
	offersInvalidate,
	releaseUnconfirmedRecord,
	useInvalidateTableRecords,
	useInvalidationSettled,
	useRecordsBeingInvalidated,
	useUnconfirmedRecords,
} from '@/integrations/api/instance/database/invalidateTableRecords';
import {
	describeIncompletePut,
	replaceRecordsBlockedReason,
	usePutTableRecords,
} from '@/integrations/api/instance/database/putTableRecords';
import {
	CONFIRMED_BY_READ_BACK,
	describeConfirmedByReadBack,
	readBackByKeys,
	type ReadBackVerdict,
	refreshesOpenRecordAfter,
	refreshesTableAfter,
} from '@/integrations/api/instance/database/readBackWrite';
import {
	preloadRecordCodec,
	type RecordEncoding,
	recordEncodingFor,
} from '@/integrations/api/instance/database/recordEncoding';
import { offersSearchByText } from '@/integrations/api/instance/database/searchNearestRecords';
import {
	describeIncompleteUpdate,
	useUpdateTableRecords,
} from '@/integrations/api/instance/database/updateTableRecords';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { setWatchedValue } from '@/lib/events/watcher';
import { keyBy } from '@/lib/keyBy';
import { keyIdentity } from '@/lib/keyIdentity';
import { onClickStopPropagation } from '@/lib/onClickStopPropagation';
import { pluralize } from '@/lib/pluralize';
import { Row } from '@/lib/table';
import { describeError, shouldToastOwnFailure } from '@/react-query/queryClient';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { ColumnSizingState, ColumnVisibilityState } from '@tanstack/react-table';
import {
	BrushCleaningIcon,
	CircleCheckBigIcon,
	CircleHelpIcon,
	CircleIcon,
	CloudDownloadIcon,
	CloudUploadIcon,
	EllipsisIcon,
	ExternalLinkIcon,
	FunnelIcon,
	FunnelPlusIcon,
	FunnelXIcon,
	ListFilterIcon,
	PlusIcon,
	RefreshCwIcon,
	RotateCwIcon,
	ScanSearchIcon,
	TextSearchIcon,
	TimerOffIcon,
	Trash2Icon,
	TrashIcon,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { AdvancedFilterDialog } from './AdvancedFilterDialog';
import { ColumnFiltersSchema } from './ColumnFilters';
import { EmptyResultSet } from './EmptyResultSet';
import { FilterSyntaxHelp } from './FilterSyntaxHelp';
import { FullTextSearchDialog } from './FullTextSearchDialog';
import { PickColumnsDropdown } from './PickColumnsDropdown';
import { SimilarRecordsDialog, VectorSearchRequest } from './SimilarRecordsDialog';
import { UncountedPage, uncountedTotal } from './TablePagination';
import { rowSelectionKey, TableRowSelection, TableView } from './TableView';

// Stable so `useEffectedState` can reset to it without rebuilding a set on every render.
const EMPTY_SELECTION: ReadonlySet<unknown> = new Set();
const NO_ROWS: Record<string, unknown>[] = [];
const NO_EXTRA_ATTRIBUTES: ExtraRecordAttribute[] = [];

type FilterValues = Record<string, string | undefined>;

type PendingConfirmation =
	& { context: string }
	& (
		| {
			kind: 'fullScan';
			conditions: SearchFilter[];
			scans: FullScan[];
			formValues: FilterValues;
			advanced: boolean;
		}
		| { kind: 'cleanupOrphanBlobs' }
		| { kind: 'deleteSelected'; hashValues: unknown[] }
		| { kind: 'invalidateSelected'; hashValues: unknown[]; refresh: boolean }
		| { kind: 'invalidateMatching'; conditions: InvalidateFilter[]; refresh: boolean }
	);

// A filter applied without a condition that failed to parse: the grid shows what the rest match, and an action on every
// match would reach more records than the filter typed.
const partialFilters = new WeakSet<readonly SearchFilter[]>();

export function DatabaseTableView({
	instanceDatabaseMap,
	instanceDatabaseMapLoading = false,
	databaseName,
	tableName,
}: {
	instanceDatabaseMap?: InstanceDatabaseMap;
	/** `describe_all` is on its first fetch, so `instanceDatabaseMap` is missing for now rather than for good. */
	instanceDatabaseMapLoading?: boolean;
	databaseName: string;
	tableName: string;
}) {
	const allParams: {
		organizationId?: string;
		clusterId?: string;
		instanceId?: string;
	} = useParams({ strict: false });

	const instanceParams = useInstanceClientIdParams();
	const { clusterId, instanceId } = allParams;

	const { toggled: onlyIfCached, toggle: toggleOnlyCached } = useToggler(true);

	const isStaffInstanceOperator = useStaffPermission('instance:update');
	const canReadRecords = !useInstanceSchemaTableReadDenied(instanceId ?? clusterId, databaseName, tableName);
	const canAddRecords = useInstanceSchemaTablePermission(instanceId ?? clusterId, databaseName, tableName, 'insert');
	const canImportData = useInstanceImportDataPermission(instanceId ?? clusterId, databaseName, tableName);
	const importCapabilities = useInstanceImportCapabilities();
	const canEditRecords = useInstanceSchemaTablePermission(instanceId ?? clusterId, databaseName, tableName, 'update');
	const canDeleteRecords = useInstanceSchemaTablePermission(instanceId ?? clusterId, databaseName, tableName, 'delete');
	const canManageBrowseInstance = useInstanceBrowseManagePermission();

	const { data: describeTableData, isFetching: isDescribeFetching, refetch: refetchDescribe } = useQuery(
		getDescribeTableQueryOptions({
			...instanceParams,
			databaseName,
			tableName,
		}),
	);
	// describe_all (which feeds `instanceDatabaseMap`) is fetched without record counts so it returns fast;
	// describe_table backfills this table's count asynchronously. Render schema from whichever arrives first
	// -- the map is usually ready before describe_table -- so columns and records are never gated on the
	// (slower) count scan. describe_table wins once present: it's the per-table, refresh-invalidated copy.
	const databaseTables = describedDatabase(instanceDatabaseMap, databaseName);
	const tableFromMap = describedTable(instanceDatabaseMap, databaseName, tableName);
	const instanceTable = describeTableData ?? tableFromMap;
	const recordEncoding = useMemo(() => recordEncodingFor(instanceParams.instanceClient), [
		instanceParams.instanceClient,
	]);
	const listEncoding = listEncodingFor(recordEncoding, instanceTable);
	useEffect(() => {
		if (listEncoding === 'cbor') {
			preloadRecordCodec();
		}
	}, [listEncoding]);
	// Only Harper 5.3+ describes full-text indexes, and only those with a source this user can read, so
	// their presence is the whole gate for the search tester: no version check could add anything.
	const fullTextIndexes = instanceTable?.full_text_indexes ?? [];
	const [isFullTextSearchOpen, setIsFullTextSearchOpen] = useEffectedState(false, allParams);
	const vectors = useMemo(() => vectorAttributes(instanceTable), [instanceTable]);
	const textVectors = useMemo(() => textSearchableVectors(vectors), [vectors]);
	// A Find Similar seed is captured when it is clicked, so the search is for the record that was open then.
	const [vectorSearch, setVectorSearch] = useEffectedState<VectorSearchRequest | undefined>(undefined, allParams);

	// What the empty state may actually invite, each gated on the source it would use rather than on
	// `methods.*`: `methods.sample` and `methods.file` share one path (see IMPORT_METHOD_PATHS), so
	// either is true for a bare `insert` grant -- which offers a dataset dropdown with nothing in it
	// on a table that has no columns to generate rows for.
	const canImportFile = canImportData && importCapabilities.methods.file;
	const canImportUrl = canImportData && importCapabilities.methods.url;
	const canSeedSample = canImportData && importCapabilities.allowsSource('csv-data');
	const attributesMap = useMemo(() => keyBy(instanceTable?.attributes ?? [], 'attribute'), [instanceTable]);
	// Newer Harper servers omit relationship attributes from describe entirely; the component
	// schema files still declare them (with exact from/to key mappings), so browse reads those too.
	const schemaFilesAccess = useInstanceOperationAccess('get_component_file');
	const { data: schemaRelationshipMap, isLoading: schemaRelationshipsQueryLoading } = useQuery(
		getSchemaRelationshipsQueryOptions({ ...instanceParams, enabled: schemaFilesAccess === true }),
	);
	const schemaRelationshipsLoading = schemaRelationshipsQueryLoading || schemaFilesAccess === undefined;
	const schemaFileLinks = useSchemaFileLinks(databaseName, tableName);
	// Removing an attribute needs the `put` operation, added in Harper 5.3.0, and searching by text needs
	// 5.4.2. Both are offered only from the version, read here rather than discovered by a failure. A role
	// Harper won't tell gets a settled answer at once, not retries: neither gate blocks on it.
	const { data: registrationInfo, isPending: isVersionPending } = useQuery(
		getRegistrationInfoQueryOptions(instanceParams),
	);
	// Not `canEditRecords && canAddRecords`: those fold in the `update`/`insert` operation allowlists,
	// which Harper doesn't require for `put`, and they stay true for an attribute-scoped role that
	// Harper refuses outright. `put` has its own authorization shape, so it gets its own check.
	const hasReplaceGrants = useInstanceTablePutPermission(instanceId ?? clusterId, databaseName, tableName);
	const replaceBlockedReason = replaceRecordsBlockedReason(registrationInfo?.version, hasReplaceGrants);
	const canReplaceRecords = replaceBlockedReason === undefined;
	// Every table: `describe_table` can't tell a caching table apart (see the databases DESIGN.md).
	const canInvalidateRecords = useInstanceTableInvalidatePermission(instanceId ?? clusterId, databaseName, tableName)
		&& offersInvalidate(registrationInfo?.version, !isVersionPending);
	const schemaRelationships = declaredRelationships(schemaRelationshipMap, databaseName, tableName);
	// Read the attributes from the same map the modal's Random Data option reads (NOT the
	// describe-first `instanceTable`): where the two disagree, offering Seed reopens the empty-dropdown
	// dead end this gate exists to close.
	const fillableAttributes = useMemo(
		() => randomizableAttributes(tableFromMap?.attributes, databaseTables, schemaRelationships),
		[tableFromMap, databaseTables, schemaRelationships],
	);
	const canSeedRandom = canImportData
		&& importCapabilities.allowsSource('json-records')
		&& fillableAttributes.length > 0;
	// Relationship attributes get resolved cell values, link chips, and sub-property filters;
	// they are also excluded from record add/edit JSON since the server rejects writes that
	// assign them.
	const relationshipInfoMap = useMemo(
		() => getRelationshipInfoMap(instanceTable, databaseTables, schemaRelationships),
		[instanceTable, databaseTables, schemaRelationships],
	);
	const syntheticGetAttributes = useMemo(
		() => buildSyntheticGetAttributes(instanceTable, databaseTables),
		[instanceTable, databaseTables],
	);
	const syntheticAttributes = useMemo(
		() => syntheticAttributeNames(instanceTable?.attributes, databaseTables, schemaRelationships),
		[instanceTable, databaseTables, schemaRelationships],
	);
	const [selectedIds, setSelectedIds] = useEffectedState<null | unknown[]>(null, allParams);
	// The encoding of the page `selectedIds` came from: a key read as JSON stays suspect after a CBOR page
	// replaces that page.
	const [selectedIdsEncoding, setSelectedIdsEncoding] = useEffectedState<RecordEncoding>('json', allParams);
	const [isEditModalOpen, setIsEditModalOpen] = useState(false);
	// The row the user clicked, straight from the list query. We keep it so the edit modal can fall
	// back to showing it read-only when the record can't be fetched by its declared primary key --
	// either the row has no value for that key, or it has one but nothing is stored under it (both
	// happen when a table's primary key was changed after rows existed; see #1199).
	const [clickedRow, setClickedRow] = useEffectedState<Record<string, unknown> | null>(null, allParams);
	// Where the open record sits in the page the grid is showing, so the editor can say which record
	// it is and step to its neighbours. Null when nothing is open.
	const [openRowIndex, setOpenRowIndex] = useEffectedState<number | null>(null, allParams);
	// A step off either end of the page can only open its record once the neighbouring page has been
	// fetched: which end of it to open, plus the page to put the grid back on if that fetch brings
	// nothing (an empty page, or a failed request -- both list queries are `retry: false`).
	const [pendingRecordStep, setPendingRecordStep] = useState<
		{ end: 'first' | 'last'; fromPage: number; totalRecords: number | undefined } | null
	>(null);
	// While that page loads, the open record is the one the user stepped away from -- so the editor
	// shows nothing rather than a record its own header can no longer name.
	const isStepPending = pendingRecordStep !== null;

	// Only `describe_all` (`instanceDatabaseMap`) knows how many tables the database has, and an
	// allowlist can grant `describe_table` + search without it -- so a table can render fine while
	// this stays unanswered. Phrased as the decision rather than the fact ("is this the last table?"
	// answers `false` when it simply doesn't know, which would offer an irreversible action on a
	// guess): dropping a table needs positive evidence that another one remains.
	const canDropTable = useMemo(
		() => canManageBrowseInstance && describedTableNames(instanceDatabaseMap, databaseName).length > 1,
		[canManageBrowseInstance, instanceDatabaseMap, databaseName],
	);

	const { toggled: filtersToggled, toggleOn: showFilters, toggleOff: hideFilters } = useToggler(false);
	const { toggled: filterHelpToggled, toggle: toggleFilterHelp } = useToggler(false);
	const columnFiltersForm = useForm({
		resolver: zodResolver(ColumnFiltersSchema),
	});
	const { reset: resetFiltersForm } = columnFiltersForm;
	const columnFiltersValues = columnFiltersForm.watch();

	const [appliedSearchConditions, setAppliedSearchConditions] = useEffectedState<SearchFilter[] | null>(null, [
		allParams.clusterId,
		allParams.instanceId,
		databaseName,
		tableName,
	]);
	const [fullScanAllowed, setFullScanAllowed] = useEffectedState(false, [
		allParams.clusterId,
		allParams.instanceId,
		databaseName,
		tableName,
	]);
	const [advancedFilterApplied, setAdvancedFilterApplied] = useEffectedState(false, [
		allParams.clusterId,
		allParams.instanceId,
		databaseName,
		tableName,
	]);
	const [advancedFilterSeed, setAdvancedFilterSeed] = useEffectedState<SearchFilter[] | null>(null, [
		allParams.clusterId,
		allParams.instanceId,
		databaseName,
		tableName,
	]);

	const translateFilterValues = useCallback((values: Record<string, string | undefined>) => {
		const conditions: SearchCondition[] = [];
		let dropped = false;
		for (const key in values) {
			const value = values[key];
			if (value?.length) {
				try {
					conditions.push(
						...translateColumnFilterToSearchConditions(
							key,
							value,
							attributesMap[key],
							Object.hasOwn(relationshipInfoMap, key) ? relationshipInfoMap[key] : undefined,
						),
					);
				} catch (err) {
					toast.error(String(err));
					dropped = true;
				}
			}
		}
		if (dropped) {
			partialFilters.add(conditions);
		}
		return conditions;
	}, [attributesMap, relationshipInfoMap]);

	const { filters: urlFilters }: { filters?: Record<string, string> } = useSearch({ strict: false });
	const urlFiltersKey = JSON.stringify([databaseName, tableName, urlFilters ?? null]);
	const confirmationContext = JSON.stringify([instanceParams.entityId, urlFiltersKey]);
	const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
	if (pendingConfirmation && pendingConfirmation.context !== confirmationContext) {
		setPendingConfirmation(null);
	}

	// Empty rather than left out: an input left out of a reset falls back to an earlier filter's value.
	const { getValues: getFilterValues } = columnFiltersForm;
	const onlyThese = useCallback(
		(formValues: FilterValues) => ({
			...Object.fromEntries(Object.keys(getFilterValues()).map((name) => [name, ''])),
			...formValues,
		}),
		[getFilterValues],
	);
	const commitSearchConditions = useCallback(
		(conditions: SearchFilter[], allowFullScan: boolean, formValues: FilterValues, advanced: boolean) => {
			setFullScanAllowed(allowFullScan);
			setAppliedSearchConditions(conditions.length ? conditions : null);
			setAdvancedFilterApplied(advanced && conditions.length > 0);
			resetFiltersForm(onlyThese(formValues));
			if (advanced) {
				setAdvancedFilterSeed(null);
				showFilters();
			}
		},
		[
			setFullScanAllowed,
			setAppliedSearchConditions,
			setAdvancedFilterApplied,
			onlyThese,
			resetFiltersForm,
			setAdvancedFilterSeed,
			showFilters,
		],
	);

	// The only way a filter is applied, typed, deep-linked or advanced, so one that no index can answer never runs
	// without the user agreeing to read the whole table.
	const applySearchConditions = useCallback(
		(conditions: SearchFilter[], formValues: FilterValues, advanced = false) => {
			const vector = vectorFilterAttribute(
				searchFilterLeaves(conditions),
				attributesMap,
				relationshipInfoMap,
				databaseTables,
			);
			if (vector) {
				toast.error(`${vector} is a vector, which can't be filtered`, {
					description: 'Harper searches a vector only by distance. Open a record and use Find Similar instead.',
				});
				return 'refused';
			}
			const scans = fullScanAttributes(conditions, attributesMap, relationshipInfoMap);
			if (scans.length) {
				setPendingConfirmation({
					kind: 'fullScan',
					context: confirmationContext,
					conditions,
					scans,
					formValues,
					advanced,
				});
				return 'asked';
			}
			commitSearchConditions(conditions, false, formValues, advanced);
			return 'applied';
		},
		[attributesMap, relationshipInfoMap, databaseTables, confirmationContext, commitSearchConditions],
	);

	const applyFilters = useCallback(() => {
		applySearchConditions(translateFilterValues(columnFiltersValues), columnFiltersValues);
	}, [applySearchConditions, translateFilterValues, columnFiltersValues]);
	const clearFilters = useCallback(() => {
		// Note sure why we need to resetFiltersForm twice here...
		resetFiltersForm({}, { keepValues: false, keepDirtyValues: false, keepDefaultValues: false });
		resetFiltersForm();
		setAppliedSearchConditions(null);
		setFullScanAllowed(false);
		setAdvancedFilterApplied(false);
		hideFilters();
	}, [hideFilters, resetFiltersForm, setAppliedSearchConditions, setFullScanAllowed, setAdvancedFilterApplied]);

	const advancedFilterFields = useMemo(
		() => filterFields(instanceTable?.attributes ?? [], relationshipInfoMap),
		[instanceTable, relationshipInfoMap],
	);
	const advancedFilterSchema = useMemo(
		() => ({ attributesMap, relationshipInfoMap }),
		[attributesMap, relationshipInfoMap],
	);
	const appliedFilterSummary = useMemo(
		() => appliedSearchConditions && describeSearchFilters(appliedSearchConditions, advancedFilterSchema),
		[appliedSearchConditions, advancedFilterSchema],
	);
	const openAdvancedFilter = useCallback(() => {
		if (appliedSearchConditions && (advancedFilterApplied || !columnFiltersForm.formState.isDirty)) {
			setAdvancedFilterSeed(appliedSearchConditions);
			return;
		}
		const seed: SearchCondition[] = [];
		for (const [key, value] of Object.entries(getFilterValues())) {
			if (!value?.length) {
				continue;
			}
			try {
				seed.push(
					...translateColumnFilterToSearchConditions(
						key,
						value,
						attributesMap[key],
						Object.hasOwn(relationshipInfoMap, key) ? relationshipInfoMap[key] : undefined,
					),
				);
			} catch {
				// An input that doesn't parse stays in the row for the user to fix.
			}
		}
		setAdvancedFilterSeed(seed);
	}, [
		appliedSearchConditions,
		advancedFilterApplied,
		columnFiltersForm.formState.isDirty,
		getFilterValues,
		attributesMap,
		relationshipInfoMap,
		setAdvancedFilterSeed,
	]);
	const applyAdvancedFilter = useCallback((conditions: SearchFilter[]) => {
		if (!conditions.length) {
			setAdvancedFilterSeed(null);
			clearFilters();
			return;
		}
		applySearchConditions(conditions, {}, true);
	}, [applySearchConditions, clearFilters, setAdvancedFilterSeed]);

	useEffect(function clearFiltersWhenParamsChange() {
		return clearFilters();
	}, [allParams, clearFilters]);

	// Deep links can carry filters (?filters={column: "value"}) — relationship cell chips use this
	// to land on the related table filtered to the linked record. Applied once per distinct search,
	// after describe, the database map and the component relationships arrive: translation needs
	// attribute types, and a relationship only the component schema declares resolves from the last two,
	// so it would otherwise go out once as an unknown attribute, behind a full-scan warning naming it.
	// When the URL filters go away (navigating to another table, or back to the bare table), the filter
	// inputs are cleared too so they don't linger stale — `appliedSearchConditions` already resets on
	// table change, and the visible inputs should stay in step with it.
	const appliedUrlFiltersKey = useRef<string | null>(null);
	useEffect(function syncFiltersFromUrl() {
		if (
			!instanceTable
			|| appliedUrlFiltersKey.current === urlFiltersKey
			|| (urlFilters && (schemaRelationshipsLoading || instanceDatabaseMapLoading))
		) {
			return;
		}
		const isInitialSync = appliedUrlFiltersKey.current === null;
		appliedUrlFiltersKey.current = urlFiltersKey;
		if (urlFilters) {
			const outcome = applySearchConditions(translateFilterValues(urlFilters), urlFilters);
			// Kept dirty until the user agrees, so Apply Filters stays on offer if they don't, in place of an
			// advanced filter's summary, as it would replace a typed filter. A refused vector leaves that summary.
			if (outcome === 'asked' || (outcome === 'refused' && !advancedFilterApplied)) {
				setAdvancedFilterApplied(false);
				resetFiltersForm(onlyThese(urlFilters), { keepDefaultValues: true });
			}
			showFilters();
		} else if (!isInitialSync) {
			// Skip the initial mount (nothing to clear yet); otherwise drop the stale inputs a
			// prior URL filter (or another table) left behind.
			clearFilters();
		}
	}, [
		urlFilters,
		urlFiltersKey,
		instanceTable,
		schemaRelationshipsLoading,
		instanceDatabaseMapLoading,
		resetFiltersForm,
		onlyThese,
		translateFilterValues,
		applySearchConditions,
		advancedFilterApplied,
		setAdvancedFilterApplied,
		showFilters,
		clearFilters,
	]);

	const primaryKey = browsePrimaryKey(instanceTable);
	const primaryKeyType = primaryKey && Object.hasOwn(attributesMap, primaryKey)
		? attributesMap[primaryKey].type
		: undefined;
	// Both list queries need a primary key, so for a table without one neither ever runs, and the grid
	// would read that "no data" as rows still in flight (#1748). True until the schema arrives without
	// one, so the spinner still covers the schema load.
	const hasPrimaryKey = !instanceTable || !!primaryKey;
	const hasKnownPrimaryKey = !!primaryKey;
	// Null until the user picks a column, so the default follows the primary key, which on a fresh
	// load only arrives after mount.
	const [chosenSort, setSort] = useEffectedState<{ attribute: string; descending: boolean } | null>(
		null,
		allParams,
	);
	const sort = useMemo(() => chosenSort ?? { attribute: primaryKey, descending: false }, [chosenSort, primaryKey]);

	// Reset to the first page when the table changes OR the applied filter changes. Without the
	// filter dependency a stale page (e.g. page 3 -> offset 40) would be sent with the new filter,
	// and a filter that matches fewer rows than that offset comes back empty (#1463).
	const [pageIndex, setPageIndex] = useEffectedState(0, [databaseName, tableName, appliedSearchConditions]);
	const [pageSize, setPageSize] = useState(20);

	// The page a step has proven to be the last one. A full unfiltered page can't say whether more
	// records follow, so the step probes; an empty answer is the only proof, and remembering it keeps
	// the Next button from offering that same dead probe again. It is dropped once the record count
	// could have let a record in past that page (`lastPageProofHolds`).
	const [knownLastPage, setKnownLastPage] = useEffectedState<LastPageProof | null>(null, [
		databaseName,
		tableName,
		appliedSearchConditions,
		// A page index means nothing once the page size changes: page 0 proven terminal at 250 rows
		// says nothing about page 0 at 20. The cache mode changes which records the list returns at
		// all, so it retires the proof too.
		pageSize,
		onlyIfCached,
	]);

	// The count comes from whichever describe carries it: the map when the server still returns counts
	// (older backends), otherwise describe_table's async backfill. The first pass is always the cheap
	// estimate (a plain describe_table caps the count scan at ~500ms); the server returns an exact value
	// for small tables (no `estimated_record_range`) and a rounded estimate + range for large ones.
	const estimatedCount = describeTableData?.record_count ?? tableFromMap?.record_count;
	const estimatedRange = describeTableData?.estimated_record_range ?? tableFromMap?.estimated_record_range;

	// Exact count is opt-in: it forces a full, unbounded scan, so we only run it when the user asks for
	// it from the pagination tooltip. Reset the request when the table changes.
	const [wantExactCount, setWantExactCount] = useEffectedState(false, [databaseName, tableName]);
	const recordsBeingInvalidated = useRecordsBeingInvalidated(instanceParams.entityId, databaseName, tableName);
	const invalidationPending = recordsBeingInvalidated.length > 0;
	const {
		data: exactCountData,
		isFetching: isExactCountFetching,
		isError: isExactCountError,
		refetch: refetchExactCount,
	} = useQuery(
		getTableRecordCountQueryOptions({
			...instanceParams,
			// the request's settle resets the count, and a scan started before then would count the old cache
			enabled: wantExactCount && !invalidationPending,
			databaseName,
			tableName,
		}),
	);
	// a count turned off keeps its cached total, which a cache action may have changed
	const exactCount = wantExactCount && !invalidationPending ? exactCountData : undefined;
	// First click enables the (initially disabled) query; later clicks retry a failed fetch via refetch.
	const requestExactCount = useCallback(() => {
		if (wantExactCount) {
			void refetchExactCount();
		} else {
			setWantExactCount(true);
		}
	}, [wantExactCount, refetchExactCount, setWantExactCount]);

	const totalRecords = exactCount ?? estimatedCount;
	const totalPages = totalRecords && hasPrimaryKey ? Math.ceil(totalRecords / pageSize) : 0;
	// A count is approximate only while we're still showing the estimate and the server flagged it as one.
	const isEstimatedCount = exactCount === undefined && estimatedRange !== undefined;

	// Kept at the step's count instead, a stale count could shrink and then grow back to match it.
	if (knownLastPage && knownLastPage.totalRecords !== totalRecords) {
		setKnownLastPage(
			lastPageProofHolds(knownLastPage, { totalRecords, isEstimated: isEstimatedCount }, pageSize)
				? { ...knownLastPage, totalRecords }
				: null,
		);
	}

	const useFilteredList = filtersToggled && !!appliedSearchConditions;
	const shownFilter = useFilteredList ? appliedSearchConditions : null;
	const matchingConditions = useMemo(
		() =>
			canInvalidateRecords && hasKnownPrimaryKey && shownFilter && !partialFilters.has(shownFilter)
				? invalidateConditionsFor(
					shownFilter,
					(attribute) => Object.hasOwn(attributesMap, attribute) && !syntheticAttributes.includes(attribute),
				)
				: undefined,
		[canInvalidateRecords, hasKnownPrimaryKey, shownFilter, attributesMap, syntheticAttributes],
	);
	const canInvalidateMatching = useInstanceTableInvalidatePermission(
		instanceId ?? clusterId,
		databaseName,
		tableName,
		matchingConditions && {
			primaryKey,
			attributes: [...new Set(invalidateFilterLeaves(matchingConditions).map((condition) => condition.attribute))],
		},
	);
	const invalidateMatchingConditions = canInvalidateMatching ? matchingConditions : undefined;

	// One identity owns everything scoped to the visible rows: selection, the shift anchor, and scroll.
	// It is flat so names containing dots stay distinct without repeatedly escaping nested JSON keys.
	const tableIdentity = JSON.stringify([databaseName, tableName]);
	const resultSetKey = JSON.stringify([
		instanceParams.entityId,
		databaseName,
		tableName,
		pageIndex,
		pageSize,
		sort,
		useFilteredList ? appliedSearchConditions : null,
		onlyIfCached,
		listEncoding,
	]);

	// Full list
	const searchByValueParams = {
		...instanceParams,
		enabled: canReadRecords && !useFilteredList && !!primaryKey,
		databaseName,
		tableName,
		searchAttribute: primaryKey,
		sort,
		pageSize,
		pageIndex,
		onlyIfCached,
		getAttributes: syntheticGetAttributes,
		encoding: listEncoding,
	};
	const searchByValueOptions = getSearchByValueOptions(searchByValueParams);
	const { data: fullTableData, isFetching: tableDataFetching, isError: isFullTableError } = useQuery(
		searchByValueOptions,
	);

	// Filtered list
	const searchByConditionsParams = {
		...instanceParams,
		enabled: canReadRecords && useFilteredList && !!primaryKey,
		databaseName,
		tableName,
		conditions: appliedSearchConditions,
		sort,
		pageSize,
		pageIndex,
		onlyIfCached,
		getAttributes: syntheticGetAttributes,
		allowFullScan: fullScanAllowed,
		encoding: listEncoding,
	};
	const searchByConditionsOptions = getSearchByConditionsOptions(searchByConditionsParams);
	const { data: filteredTableData, isFetching: tableConditionsDataFetching, isError: isFilteredTableError } = useQuery(
		searchByConditionsOptions,
	);

	const tableData = useFilteredList ? filteredTableData : fullTableData;
	const isFetching = tableDataFetching || tableConditionsDataFetching;
	// Whether the page the grid is asking for came back as a failure. Needed by the pending step
	// below: with `retry: false`, a failed page leaves `pageRows` undefined forever, which is
	// otherwise indistinguishable from a fetch still in flight.
	const isPageError = useFilteredList ? isFilteredTableError : isFullTableError;
	// The page the grid is showing. Undefined while a page is in flight -- neither list query keeps
	// the previous page's data -- which is what tells a pending record step that its page hasn't
	// arrived yet.
	const pageRows = tableData?.data;
	const pageEncoding = tableData?.encoding ?? 'json';

	// Primary-key values of the checked rows. Selection describes the rows on screen, so it is dropped
	// whenever they change -- otherwise paging away would leave a "Delete Selected" armed with records
	// the user can no longer see. Also when the same rows arrive in another encoding: a key a JSON read
	// rounded can equal another record's exact key.
	const [selectedKeys, setSelectedKeys] = useEffectedState<ReadonlySet<unknown>>(EMPTY_SELECTION, [
		resultSetKey,
		pageEncoding,
	]);
	const toggleRowSelected = useCallback((key: unknown) => {
		setSelectedKeys((current) => {
			const next = new Set(current);
			if (!next.delete(key)) {
				next.add(key);
			}
			return next;
		});
	}, [setSelectedKeys]);
	const toggleAllSelected = useCallback((keys: unknown[], selectAll: boolean) => {
		setSelectedKeys(selectAll ? new Set(keys) : EMPTY_SELECTION);
	}, [setSelectedKeys]);
	// One state applied across a shift-click range, rather than a toggle per row: a range that
	// toggled would inverse whatever it crossed, so dragging it back over rows already picked would
	// silently drop them. The grid decides which state from the anchoring click -- see `selectRow`.
	const setRangeSelected = useCallback((keys: unknown[], selected: boolean) => {
		setSelectedKeys((current) => {
			const next = new Set(current);
			for (const key of keys) {
				if (selected) {
					next.add(key);
				} else {
					next.delete(key);
				}
			}
			return next;
		});
	}, [setSelectedKeys]);
	const canActOnSelection = canDeleteRecords || canInvalidateRecords;
	const rowSelection = useMemo((): TableRowSelection | undefined =>
		canActOnSelection
			? {
				selectedKeys,
				toggleRow: toggleRowSelected,
				toggleAll: toggleAllSelected,
				setRangeSelected,
				exactKeys: pageEncoding === 'cbor',
			}
			: undefined, [
		canActOnSelection,
		selectedKeys,
		toggleRowSelected,
		toggleAllSelected,
		setRangeSelected,
		pageEncoding,
	]);

	const columnAttributes = useMemo(
		() =>
			new Set([
				...(instanceTable?.attributes ?? []).map(({ attribute }) => attribute),
				...Object.keys(relationshipInfoMap),
			]),
		[instanceTable, relationshipInfoMap],
	);
	const pageExtraAttributes = useMemo(
		() => pageRows && extraRecordAttributes(pageRows, columnAttributes),
		[pageRows, columnAttributes],
	);
	// While the next page loads there are no rows to read them from, so the last page's extra columns
	// stay up rather than dropping out of the header and coming back.
	const extraAttributesKey = JSON.stringify([instanceParams.entityId, databaseName, tableName]);
	const [heldExtraAttributes, setHeldExtraAttributes] = useState({
		key: extraAttributesKey,
		extras: NO_EXTRA_ATTRIBUTES,
	});
	if (
		pageExtraAttributes
		&& (heldExtraAttributes.key !== extraAttributesKey
			|| !sameExtraRecordAttributes(heldExtraAttributes.extras, pageExtraAttributes))
	) {
		setHeldExtraAttributes({ key: extraAttributesKey, extras: pageExtraAttributes });
	}
	const extraAttributes = pageExtraAttributes
		?? (heldExtraAttributes.key === extraAttributesKey ? heldExtraAttributes.extras : NO_EXTRA_ATTRIBUTES);
	const { dataTableColumns } = formatBrowseDataTableHeader(instanceTable, relationshipInfoMap, extraAttributes);
	// The table's count doesn't describe a filtered result set, and a search reports no count of its own.
	const uncountedPage: UncountedPage | undefined = useFilteredList
		? { rowCount: filteredTableData?.data.length, hasNextPage: filteredTableData?.hasNextPage }
		: undefined;
	// Unfiltered, a page shorter than `pageSize` is the last (both lists page by offset/limit), but a
	// full one is only proven terminal by a step that found nothing past it.
	const hasNextPage = uncountedPage
		? !!uncountedPage.hasNextPage
		: !!pageRows && pageRows.length === pageSize
			&& knownLastPage?.pageIndex !== pageIndex;

	// What counts as selected is DERIVED from the rows on screen, not just read out of the stored
	// set. The epoch reset and the refresh clear bound what can accumulate, but neither fires when
	// the list query swaps its rows under unchanged parameters -- adding a record invalidates this
	// query and can push a checked row onto another page, and React Query refetches on window focus
	// (this app registers no `defaultOptions`, so that default is live). Either leaves a key in the
	// set with no row to show for it, and "Delete Selected" armed for a record nobody can see.
	// Deriving makes "the selection describes rows on screen" hold by construction rather than by
	// remembering to clear at every moment that could break it.
	const visibleSelectedKeys = useMemo(
		() =>
			(pageRows ?? [])
				.map((row) => rowSelectionKey(row, primaryKey, primaryKeyType, pageEncoding === 'cbor'))
				.filter((key) => key !== undefined && selectedKeys.has(key)),
		[pageRows, primaryKey, primaryKeyType, pageEncoding, selectedKeys],
	);

	const blobAttributes = useMemo(
		() => (instanceTable?.attributes ?? []).filter(({ type }) => type === 'Blob').map(({ attribute }) => attribute),
		[instanceTable],
	);

	// The clicked row can't be shown from the server in four cases. Two stem from a table whose
	// declared primary key doesn't match how its rows are actually stored (see #1199):
	//   - missingPrimaryKey: the row has no value for the declared primary key at all.
	//   - recordUnavailable: it has a value, we looked it up, but nothing is stored under that key
	//     (Harper kept keying rows by the original attribute), so the fetch comes back empty.
	//   - keyTooLarge: a list read as JSON may have rounded its integer key past 2^53, so a lookup could load the record
	//     stored under the rounded value. One read as CBOR is exact.
	//   - recordReadError: the lookup failed, or answered with something other than a list of records.
	// In each we show the row the list already gave us, read-only, with an explanation.
	const missingPrimaryKey = isEditModalOpen && !isStepPending && !!clickedRow
		&& (primaryKey ? clickedRow[primaryKey] == null : true);
	const hasRoundedKey = selectedIdsEncoding === 'json' && !!selectedIds?.some(isRoundedNumberKey);
	const keyTooLarge = isEditModalOpen && !isStepPending && hasRoundedKey;
	// Harper's search_by_id takes only string and number keys, so a composite key is shown as listed.
	const hasCompositeKey = !hasRoundedKey && !!selectedIds?.some(isExactCompositeKey);

	// One by id
	const openRecordLookup = getSearchByIdOptions({
		...instanceParams,
		enabled: isEditModalOpen && !hasRoundedKey && !hasCompositeKey,
		databaseName: databaseName,
		tableName: tableName,
		ids: selectedIds,
		encoding: recordEncoding,
		primaryKey,
	});
	const {
		data: searchByIdData,
		isFetching: isSearchByIdFetching,
		isError: isSearchByIdError,
		error: searchByIdError,
	} = useQuery(openRecordLookup);

	const fetchedRecord = searchByIdData?.data;
	// Checked even mid-refetch, when a cached malformed answer would otherwise reach the editor and crash it.
	const fetchedRecords = Array.isArray(fetchedRecord) && !recordShapeError(fetchedRecord) ? fetchedRecord : undefined;
	const lookingUp = !missingPrimaryKey && !keyTooLarge && !isStepPending && !!selectedIds?.length;
	const lookupAnswered = lookingUp && !isSearchByIdFetching && !isSearchByIdError && searchByIdData !== undefined;
	// A failed or malformed lookup says nothing about the key, so it gets its own reason rather than the #1199 one.
	// A failed lookup stays failed through its retry, which keeps the copy from before it: one an invalidation may have
	// replaced.
	const recordReadError = lookingUp && isSearchByIdError
		? describeError(searchByIdError).message
		: lookupAnswered && !fetchedRecords
		? "Harper's answer wasn't a list of records."
		: undefined;
	const recordUnavailable = lookupAnswered && fetchedRecords?.length === 0;
	const unaddressable = missingPrimaryKey || keyTooLarge || recordUnavailable || recordReadError !== undefined;
	const editorRecords = isStepPending
		? undefined
		: unaddressable || hasCompositeKey
		? (clickedRow ? [clickedRow] : undefined)
		: fetchedRecords;
	// Only from the stored record, which an unaddressable row isn't.
	const editorSeed = useMemo(
		() => unaddressable ? undefined : similarRecordsSeed(editorRecords, primaryKey, vectors),
		[unaddressable, editorRecords, primaryKey, vectors],
	);

	const { mutate: updateTableRecords, isPending: isUpdateTableRecordsPending } = useUpdateTableRecords();
	const { mutate: deleteTableRecords } = useDeleteTableRecords();
	const tableDeletePending = useTableDeletePending(instanceParams.entityId, databaseName, tableName);
	const { mutate: putTableRecords, isPending: isPutTableRecordsPending } = usePutTableRecords();
	const { mutate: invalidateTableRecords } = useInvalidateTableRecords();
	// Edits wait for the copy the request leaves. Compared by value, since a refetch replaces a composite key's array.
	const openKeyText = selectedIds?.length ? keyIdentity(selectedIds[0]) : undefined;
	const openRecordReloading = openKeyText !== undefined
		&& recordsBeingInvalidated.some((ids) => ids === undefined || ids.some((id) => keyIdentity(id) === openKeyText));
	// A request Harper didn't answer may still be running, so a record it may reach can be read before its write lands,
	// cached copy included. Each opens read-only until the user reads it again after the latest such settle.
	const unconfirmed = useUnconfirmedRecords(instanceParams.entityId, databaseName, tableName);
	const openRecordUnconfirmed = openKeyText !== undefined
		&& (unconfirmed.everyRecord || unconfirmed.keys.has(openKeyText))
		&& !unconfirmed.readAgain.has(openKeyText);
	const queryClient = useQueryClient();
	const openRecordLookupKey = openRecordLookup.queryKey;
	const reloadOpenRecord = useCallback(() => {
		if (openKeyText === undefined) {
			return;
		}
		const { generation } = unconfirmed;
		// That lookup's own state, not the editor's observer, which may have moved on to another record by the answer.
		const updatesBefore = queryClient.getQueryState(openRecordLookupKey)?.dataUpdateCount ?? 0;
		void queryClient.refetchQueries({ queryKey: openRecordLookupKey, exact: true }).then(() => {
			const read = queryClient.getQueryState<{ data?: unknown }>(openRecordLookupKey);
			// A cancelled or failed read leaves no new copy, and a malformed answer is no copy at all.
			if (
				read?.status === 'success' && read.dataUpdateCount > updatesBefore && Array.isArray(read.data?.data)
				&& !recordShapeError(read.data.data)
			) {
				releaseUnconfirmedRecord(
					queryClient,
					instanceParams.entityId,
					databaseName,
					tableName,
					openKeyText,
					generation,
				);
			}
		});
	}, [
		openKeyText,
		unconfirmed,
		openRecordLookupKey,
		queryClient,
		instanceParams.entityId,
		databaseName,
		tableName,
	]);
	const { mutate: cleanupOrphanBlobs, isPending: isCleanupOrphanBlobsPending } = useCleanupOrphanBlobsMutation();

	// The view stays mounted when the route moves to another table, so a request can settle after the user
	// has left the table it named. Its refetch doesn't reach the table on screen, so neither does its reset.
	const tableScope = JSON.stringify([instanceParams.entityId, databaseName, tableName]);
	const currentTableScope = useRef(tableScope);
	useLayoutEffect(() => {
		currentTableScope.current = tableScope;
	}, [tableScope]);
	const forgetPageState = useCallback(() => {
		if (tableScope !== currentTableScope.current) {
			return;
		}
		// Records may have been added since a step proved a page terminal, so that proof retires
		// with the data it was made against.
		setKnownLastPage(null);
		// So does the selection: it names records by primary key, and a refetch is precisely the
		// moment the rows behind those keys can change without the query params moving. Anything
		// that refreshes the grid -- the toolbar button, a write of ours, another writer's row
		// landing -- leaves the checked set describing rows nobody has looked at.
		setSelectedKeys(EMPTY_SELECTION);
	}, [tableScope, setKnownLastPage, setSelectedKeys]);
	const refreshTable = useCallback(
		() => {
			forgetPageState();
			return queryClient.invalidateQueries({ queryKey: [instanceParams.entityId, databaseName, tableName] });
		},
		[queryClient, instanceParams.entityId, databaseName, tableName, forgetPageState],
	);
	// `refreshTable`'s prefix does NOT reach the open record (see `searchByIdInvalidationKey`). Without this, a removal
	// that landed left the row editor's cached record intact, and reopening that row within its gcTime rendered the
	// attribute the user had just removed — the exact symptom #1643 is about.
	const refreshOpenRecord = useCallback(
		() =>
			queryClient.invalidateQueries({
				queryKey: searchByIdInvalidationKey(instanceParams.entityId, databaseName, tableName),
			}),
		[queryClient, instanceParams.entityId, databaseName, tableName],
	);

	const onCleanupOrphanBlobs = useCallback(() => {
		setPendingConfirmation({ kind: 'cleanupOrphanBlobs', context: confirmationContext });
	}, [confirmationContext]);
	const cleanupOrphanBlobsNow = useCallback(() => {
		cleanupOrphanBlobs({
			...instanceParams,
			databaseName,
		}, {
			onSuccess: (data) => {
				toast.success(data.message || 'Orphan blobs cleanup started successfully');
				refreshTable();
			},
			onError: (error) => {
				if (shouldToastOwnFailure(error)) {
					toast.error(error instanceof Error ? error.message : 'Failed to cleanup orphan blobs');
				}
			},
		});
	}, [cleanupOrphanBlobs, databaseName, instanceParams, refreshTable]);

	// The toolbar exports what's on screen (active filters + sort); the tree/overview export the whole
	// table. Both go through the shared hook, which never names a relationship attribute -- resolved
	// relationship objects don't serialize usefully into CSV cells.
	const { exportTable, isExporting } = useExportTable();
	const onExportClicked = useCallback((format: TableExportFormat) => {
		void exportTable({
			format,
			databaseName,
			tableName,
			primaryKey,
			sort,
			conditions: useFilteredList ? appliedSearchConditions : null,
			allowFullScan: useFilteredList && fullScanAllowed,
			instanceTable,
			databaseTables,
		});
	}, [
		exportTable,
		databaseName,
		tableName,
		primaryKey,
		sort,
		useFilteredList,
		appliedSearchConditions,
		fullScanAllowed,
		instanceTable,
		databaseTables,
	]);

	// One policy for both write paths, deliberately shared: every asymmetry between them so far has
	// come from changing one and not the other.
	//
	// A 200 is not proof the write landed — `update` skips a record it can't address and still answers
	// 200 — so an incomplete answer must not claim success. The editor stays open so the user can act
	// on the message with their edit intact, which is also why the refresh is conditional:
	// `refreshTable` invalidates this table's whole query prefix including the open record, and a
	// refetched record resets the editor's draft by design (#1600). Skip it only when the answer says
	// plainly that nothing was written — there is nothing new to read then. An undecidable answer
	// refreshes, because the write may have landed and replicated.
	const onWriteSettled = useCallback((incomplete: IncompleteWrite | undefined, confirmedByReadBack = false) => {
		if (incomplete?.wroteNothing) {
			// Nothing landed, so nothing is stale and the draft is still what the user needs in order to
			// act on the message. Refresh neither, and leave the editor open.
			toast.error("The record wasn't updated", { description: incomplete.message });
			return;
		}
		// Anything else — a full write, a partial one, or an answer we couldn't read — may have changed
		// the record, so both the grid and the open record are refreshed and the editor closes rather
		// than sitting on a draft written against data that has since moved.
		void refreshTable();
		void refreshOpenRecord();
		setIsEditModalOpen(false);
		if (incomplete) {
			toast.error("The record wasn't fully updated", { description: incomplete.message });
			return;
		}
		toastWriteSuccess('Record updated successfully', confirmedByReadBack ? 1 : undefined);
	}, [refreshTable, refreshOpenRecord]);

	// The global toast reports the failure. The editor stays open: its draft is what a retry needs.
	const onWriteUnresolved = useCallback((error: unknown) => {
		if (refreshesTableAfter(error)) {
			void refreshTable();
		}
		if (refreshesOpenRecordAfter(error)) {
			void refreshOpenRecord();
		}
	}, [refreshTable, refreshOpenRecord]);

	const readBackKeys = useCallback(
		(keys: unknown[], judge: (answer: unknown) => ReadBackVerdict) =>
			primaryKey
				? readBackByKeys(
					{
						instanceClient: instanceParams.instanceClient,
						entityType: instanceParams.entityType,
						databaseName,
						tableName,
						encoding: recordEncoding,
						primaryKeyType: instanceTable?.attributes.find(({ attribute }) => attribute === primaryKey)?.type,
						primaryKey,
					},
					keys,
					judge,
				)
				: undefined,
		[
			primaryKey,
			instanceParams.instanceClient,
			instanceParams.entityType,
			databaseName,
			tableName,
			recordEncoding,
			instanceTable,
		],
	);
	const readBackIgnored = useMemo(
		() => [...SERVER_OWNED_ATTRIBUTES, ...(syntheticAttributes ?? []), ...blobAttributes],
		[syntheticAttributes, blobAttributes],
	);

	const onRecordUpdate = useCallback((data: Record<string, unknown>[]) => {
		const before = fetchedRecords;
		updateTableRecords(
			{
				...instanceParams,
				databaseName,
				tableName,
				records: data,
				encoding: recordEncoding,
				readBack: readBackKeys(
					data.map((record) => record[primaryKey]),
					(answer) => judgeMergeReadBack({ answer, sent: data, before, primaryKey, ignored: readBackIgnored }),
				),
			},
			{
				onSuccess: (response) =>
					response === CONFIRMED_BY_READ_BACK
						? onWriteSettled(undefined, true)
						: onWriteSettled(describeIncompleteUpdate(response, data.length)),
				onError: onWriteUnresolved,
			},
		);
	}, [
		fetchedRecords,
		updateTableRecords,
		instanceParams,
		databaseName,
		tableName,
		recordEncoding,
		readBackKeys,
		primaryKey,
		readBackIgnored,
		onWriteSettled,
		onWriteUnresolved,
	]);

	// The modal routes here only for an edit that removes an attribute; see
	// `removedRecordAttributes`. Shares `isUpdateTableRecordsPending` with the update path, so the
	// editor's Save and Delete stay disabled for either write.
	const onRecordReplace = useCallback((records: Record<string, unknown>[]) => {
		const before = fetchedRecords;
		putTableRecords(
			{
				...instanceParams,
				databaseName,
				tableName,
				records,
				encoding: recordEncoding,
				readBack: readBackKeys(
					records.map((record) => record[primaryKey]),
					(answer) => judgeReplaceReadBack({ answer, sent: records, before, primaryKey, ignored: readBackIgnored }),
				),
			},
			{
				onSuccess: (response) =>
					response === CONFIRMED_BY_READ_BACK
						? onWriteSettled(undefined, true)
						: onWriteSettled(describeIncompletePut(response, records.length)),
				onError: onWriteUnresolved,
			},
		);
	}, [
		fetchedRecords,
		putTableRecords,
		instanceParams,
		databaseName,
		tableName,
		recordEncoding,
		readBackKeys,
		primaryKey,
		readBackIgnored,
		onWriteSettled,
		onWriteUnresolved,
	]);

	const onDeleteRecord = useCallback((hashes: unknown[]) => {
		deleteTableRecords(
			{
				...instanceParams,
				databaseName,
				tableName,
				hashValues: hashes,
				encoding: recordEncoding,
				readBack: readBackKeys(hashes, (answer) => judgeDeleteReadBack({ answer, keys: hashes, primaryKey })),
			},
			{
				onSuccess: (response) => {
					const confirmed = response === CONFIRMED_BY_READ_BACK;
					const incomplete = confirmed ? undefined : describeIncompleteDelete(response, hashes.length);
					if (incomplete?.wroteNothing) {
						// The record is still there, so nothing is stale and the user needs it in front
						// of them to act on the message -- the same call `onWriteSettled` makes for a
						// write that landed nothing. Refresh neither, and leave the editor open.
						toast.error("The record wasn't deleted", { description: incomplete.message });
						return;
					}
					// `refreshTable` also drops the selection: this record may well be one of the
					// checked rows. `refreshOpenRecord` is the second invalidation -- `refreshTable`'s
					// prefix doesn't reach `search_by_id`, so without it reopening the row inside
					// `gcTime` serves the record that was just deleted.
					void refreshTable();
					void refreshOpenRecord();
					setIsEditModalOpen(false);
					if (incomplete) {
						toast.error("The record wasn't fully deleted", { description: incomplete.message });
						return;
					}
					toastWriteSuccess('Record deleted successfully', confirmed ? 1 : undefined);
				},
				onError: onWriteUnresolved,
			},
		);
	}, [
		deleteTableRecords,
		instanceParams,
		databaseName,
		tableName,
		recordEncoding,
		readBackKeys,
		primaryKey,
		refreshTable,
		refreshOpenRecord,
		onWriteUnresolved,
	]);

	// Bulk delete from the toolbar. Unlike the editor's single-record delete there is no record in
	// front of the user to check against, so it confirms first; both read the answer the same way.
	const onDeleteSelected = useCallback(() => {
		if (pageEncoding === 'json' && visibleSelectedKeys.some(isRoundedNumberKey)) {
			toast.error("Some selected records can't be deleted from here", {
				description:
					'Their primary key is a whole number past 2^53, which the table list may have rounded, so deleting by that value could remove a different record. Unselect them to delete the rest.',
			});
			return;
		}
		if (visibleSelectedKeys.length) {
			setPendingConfirmation({ kind: 'deleteSelected', context: confirmationContext, hashValues: visibleSelectedKeys });
		}
	}, [pageEncoding, visibleSelectedKeys, confirmationContext]);
	const onInvalidateSelected = useCallback((refresh: boolean) => {
		if (visibleSelectedKeys.length) {
			setPendingConfirmation({
				kind: 'invalidateSelected',
				context: confirmationContext,
				hashValues: visibleSelectedKeys,
				refresh,
			});
		}
	}, [visibleSelectedKeys, confirmationContext]);
	const onInvalidateMatching = useCallback((refresh: boolean) => {
		if (invalidateMatchingConditions) {
			setPendingConfirmation({
				kind: 'invalidateMatching',
				context: confirmationContext,
				conditions: invalidateMatchingConditions,
				refresh,
			});
		}
	}, [invalidateMatchingConditions, confirmationContext]);
	// The question names the rows on screen; once a refetch moves them it names rows nobody can see.
	if (
		(pendingConfirmation?.kind === 'deleteSelected' || pendingConfirmation?.kind === 'invalidateSelected')
		&& (pendingConfirmation.hashValues.length !== visibleSelectedKeys.length
			|| pendingConfirmation.hashValues.some((key) => !visibleSelectedKeys.includes(key)))
	) {
		setPendingConfirmation(null);
	}
	const deleteSelectedNow = useCallback((hashValues: unknown[]) => {
		deleteTableRecords(
			{
				...instanceParams,
				databaseName,
				tableName,
				hashValues,
				encoding: recordEncoding,
				readBack: readBackKeys(hashValues, (answer) => judgeDeleteReadBack({ answer, keys: hashValues, primaryKey })),
			},
			{
				onSuccess: (response) => {
					// `refreshTable` drops the selection -- these rows are exactly the ones that just
					// changed underneath it -- and `refreshOpenRecord` reaches the `search_by_id` entry
					// it cannot, in case one of them is a record the editor still has cached.
					void refreshTable();
					void refreshOpenRecord();
					const confirmed = response === CONFIRMED_BY_READ_BACK;
					const incomplete = confirmed ? undefined : describeIncompleteDelete(response, hashValues.length);
					if (incomplete) {
						toast.error("The records weren't all deleted", { description: incomplete.message });
						return;
					}
					toastWriteSuccess(
						`${pluralize(hashValues.length, 'record', 'records')} deleted successfully`,
						confirmed ? hashValues.length : undefined,
					);
				},
				onError: onWriteUnresolved,
			},
		);
	}, [
		deleteTableRecords,
		instanceParams,
		databaseName,
		tableName,
		recordEncoding,
		readBackKeys,
		primaryKey,
		refreshTable,
		refreshOpenRecord,
		onWriteUnresolved,
	]);
	const invalidateNow = useCallback((
		selection: { ids: unknown[] } | { conditions: InvalidateFilter[] },
		refresh: boolean,
	) => {
		// A delete started while the question was open would race the reload.
		if (tableDeletePending) {
			toast.error("A delete on this table hasn't finished", {
				description: 'Run the cache action again once it has.',
			});
			return;
		}
		// Off before the request, so nothing restarts the scan while the request settles and resets the count.
		setWantExactCount(false);
		invalidateTableRecords(
			{
				...instanceParams,
				databaseName,
				tableName,
				...selection,
				refresh,
				encoding: recordEncoding,
			},
		);
	}, [
		tableDeletePending,
		setWantExactCount,
		invalidateTableRecords,
		instanceParams,
		databaseName,
		tableName,
		recordEncoding,
	]);
	const onCacheActionSettled = useCallback(() => {
		forgetPageState();
		setWantExactCount(false);
	}, [forgetPageState, setWantExactCount]);
	useInvalidationSettled(instanceParams.entityId, databaseName, tableName, onCacheActionSettled);

	const onConfirmed = () => {
		const confirmation = pendingConfirmation;
		setPendingConfirmation(null);
		switch (confirmation?.kind) {
			case 'fullScan':
				commitSearchConditions(confirmation.conditions, true, confirmation.formValues, confirmation.advanced);
				return;
			case 'cleanupOrphanBlobs':
				cleanupOrphanBlobsNow();
				return;
			case 'deleteSelected':
				deleteSelectedNow(confirmation.hashValues);
				return;
			case 'invalidateSelected':
				if (!canInvalidateRecords) {
					toast.error("You can't run cache actions on this table anymore", {
						description: 'Your permissions changed while the question was open.',
					});
					return;
				}
				invalidateNow({ ids: confirmation.hashValues }, confirmation.refresh);
				return;
			case 'invalidateMatching':
				// A role or schema refetch while the question was open can withdraw the filter's eligibility.
				if (JSON.stringify(invalidateMatchingConditions) !== JSON.stringify(confirmation.conditions)) {
					toast.error('The filter or your permissions changed', {
						description: 'Run the cache action again on the filter as it is now.',
					});
					return;
				}
				invalidateNow({ conditions: confirmation.conditions }, confirmation.refresh);
				return;
		}
	};
	const confirmationCopy = pendingConfirmation && describeConfirmation(pendingConfirmation, databaseName, tableName);

	// Point the editor at a record on the page the grid is showing. The row is kept as well as its
	// id because the editor falls back to it when the record can't be fetched by that id.
	const openRecordAt = useCallback((index: number, row: Record<string, unknown>) => {
		const primaryKeyValue = primaryKey ? row[primaryKey] : undefined;
		setClickedRow(row);
		// With no usable primary key there's nothing to look up, so skip the (doomed) fetch; otherwise
		// fetch the fresh record. Either way the modal can fall back to `clickedRow`.
		setSelectedIds(primaryKeyValue == null ? null : [primaryKeyValue]);
		setSelectedIdsEncoding(pageEncoding);
		setOpenRowIndex(index);
	}, [primaryKey, pageEncoding, setClickedRow, setSelectedIds, setSelectedIdsEncoding, setOpenRowIndex]);

	const stepToRecord = useCallback((offset: -1 | 1) => {
		if (openRowIndex === null || !pageRows) {
			return;
		}
		const index = openRowIndex + offset;
		const row = pageRows[index];
		if (row) {
			openRecordAt(index, row);
			return;
		}
		// Off the end of the page: turn the page and open its first/last record once it loads.
		const targetPage = pageIndex + offset;
		if (targetPage < 0) {
			return;
		}
		// A copy of that page still in the cache, or a read of it still in flight, can be older than the
		// page on screen (the probe's empty answer among them), so the step reads it afresh.
		queryClient.removeQueries({ queryKey: [instanceParams.entityId, databaseName, tableName], type: 'inactive' });
		setPageIndex(targetPage);
		setPendingRecordStep({ end: offset === 1 ? 'first' : 'last', fromPage: pageIndex, totalRecords });
	}, [
		openRowIndex,
		pageRows,
		openRecordAt,
		pageIndex,
		setPageIndex,
		totalRecords,
		queryClient,
		instanceParams.entityId,
		databaseName,
		tableName,
	]);

	useEffect(function openTheRecordWaitingOnTheNeighbouringPage() {
		if (!pendingRecordStep) {
			return;
		}
		if (!isEditModalOpen) {
			setPendingRecordStep(null);
			return;
		}
		const index = pendingRecordStep.end === 'first' ? 0 : (pageRows?.length ?? 0) - 1;
		const row = index >= 0 ? pageRows?.[index] : undefined;
		if (row) {
			setPendingRecordStep(null);
			openRecordAt(index, row);
			return;
		}
		if (!pageRows && !isPageError) {
			// Still fetching the page the step moved to. Anything else -- an empty page, or a request
			// that failed and (with `retry: false`) will never produce one -- has settled with nothing,
			// so fall through rather than wait for a page that isn't coming.
			return;
		}
		// The step can't complete, so put the grid back where it was and leave the editor on the
		// record it stepped away from, rather than closing it or stranding the grid on a page that
		// holds nothing.
		setPendingRecordStep(null);
		setPageIndex(pendingRecordStep.fromPage);
		if (isPageError) {
			toast.error("Couldn't load the next page of records");
			return;
		}
		if (pendingRecordStep.end === 'first') {
			// An empty page forward is proof there is nothing past the page we came from -- the only
			// proof available when that page was full. Backwards it means something else entirely
			// (records disappeared behind us), so it must not mark that page as the last one.
			const proof = { pageIndex: pendingRecordStep.fromPage, totalRecords: pendingRecordStep.totalRecords };
			if (!lastPageProofHolds(proof, { totalRecords, isEstimated: isEstimatedCount }, pageSize)) {
				return;
			}
			setKnownLastPage({ ...proof, totalRecords });
			toast.info('This is the last record');
			return;
		}
		toast.info('This is the first record');
	}, [
		pendingRecordStep,
		pageRows,
		isPageError,
		isEditModalOpen,
		openRecordAt,
		setPageIndex,
		totalRecords,
		isEstimatedCount,
		pageSize,
		setKnownLastPage,
	]);

	const onRowClick = (rowData: Row<Record<string, unknown>>) => {
		openRecordAt(rowData.index, rowData.original);
		setIsEditModalOpen(true);
	};
	const onColumnClick = (accessorKey: string, isAscending: boolean) => {
		setSort({
			attribute: accessorKey,
			descending: !isAscending,
		});
	};
	const onRefreshClick = useRefreshClick(refreshTable);

	const onAddClicked = useCallback(() => {
		setWatchedValue('ShowAddTableRecords', { databaseName, tableName });
	}, [databaseName, tableName]);

	const onImportDataClicked = useCallback(() => {
		setWatchedValue('ShowImportData', { databaseName, tableName });
	}, [databaseName, tableName]);

	const onImportOwnDataClicked = useCallback(() => {
		setWatchedValue('ShowImportData', { databaseName, tableName, method: canImportFile ? 'file' : 'url' });
	}, [databaseName, tableName, canImportFile]);
	const onSeedDataClicked = useCallback(() => {
		setWatchedValue('ShowImportData', { databaseName, tableName, method: 'sample' });
	}, [databaseName, tableName]);

	const [storedColumnVisibility, setColumnVisibility] = useSessionStorage(
		`ColumnDisplayed/${databaseName}/${tableName}` as 'ColumnDisplayed/{database}/{table}',
		{} satisfies ColumnVisibilityState,
	);
	// A relationship column shows the same key values as the foreign key backing it (and links
	// them), so the foreign-key column is collapsed away by default. The user's own choices win:
	// re-showing it from the Columns picker stores an explicit `true` that overrides the default.
	const columnVisibility = useMemo((): ColumnVisibilityState => ({
		...Object.fromEntries(collapsedForeignKeyNames(relationshipInfoMap).map((name) => [name, false])),
		...storedColumnVisibility,
	}), [relationshipInfoMap, storedColumnVisibility]);

	// A step onto another page leaves the open record briefly behind the grid, so the position and
	// the buttons wait for that page rather than describing the record the user stepped away from.
	const recordNavigation: RecordNavigation | undefined = openRowIndex === null ? undefined : {
		position: isStepPending ? undefined : pageIndex * pageSize + openRowIndex + 1,
		total: uncountedPage ? uncountedTotal(pageIndex, pageSize, uncountedPage) : totalRecords,
		isTotalEstimated: !uncountedPage && isEstimatedCount,
		hasPrevious: !isStepPending && (openRowIndex > 0 || pageIndex > 0),
		hasNext: !isStepPending && !!pageRows && (openRowIndex + 1 < pageRows.length || hasNextPage),
		onPrevious: () => stepToRecord(-1),
		onNext: () => stepToRecord(1),
	};

	const [columnSizing, setColumnSizing] = useSessionStorage(
		`ColumnSizing/${databaseName}/${tableName}` as 'ColumnSizing/{database}/{table}',
		{} satisfies ColumnSizingState,
	);

	return (
		<>
			<div className="shrink-0 flex flex-col md:flex-row md:flex-wrap items-center justify-between gap-3 pt-15 pb-4 px-4">
				<div className="flex flex-wrap gap-2">
					{canAddRecords && hasKnownPrimaryKey && (
						<Button
							variant="positiveOutline"
							onClick={onAddClicked}
							accessKey="n"
						>
							<PlusIcon />
							<span>
								Add <u>N</u>ew Record(s)
							</span>
						</Button>
					)}
					{canDeleteRecords && visibleSelectedKeys.length > 0 && (
						<Button
							variant="destructiveOutline"
							onClick={onDeleteSelected}
							disabled={tableDeletePending || invalidationPending}
						>
							<Trash2Icon className="text-destructive" />
							<span>Delete Selected ({visibleSelectedKeys.length})</span>
						</Button>
					)}
					{canInvalidateRecords && visibleSelectedKeys.length > 0 && (
						<>
							<Button
								variant="outline"
								onClick={() => onInvalidateSelected(false)}
								disabled={invalidationPending || tableDeletePending}
								title="Mark the cached copies stale, so the next read, other than an Only If Cached one, loads each record from the table's source"
							>
								<TimerOffIcon />
								<span>Invalidate Cache ({visibleSelectedKeys.length})</span>
							</Button>
							<Button
								variant="outline"
								onClick={() => onInvalidateSelected(true)}
								disabled={invalidationPending || tableDeletePending}
								title="Reload the records from the table's source; a record with a cached copy keeps serving it until its reload is stored"
							>
								<RotateCwIcon />
								<span>Refresh from Source ({visibleSelectedKeys.length})</span>
							</Button>
						</>
					)}
					{invalidateMatchingConditions && visibleSelectedKeys.length === 0 && (
						<>
							<Button
								variant="outline"
								onClick={() => onInvalidateMatching(false)}
								disabled={invalidationPending || tableDeletePending}
								title="Mark stale every cached copy that matches the filter, on any page, so the next read of each, other than an Only If Cached one, loads it from the table's source"
							>
								<TimerOffIcon />
								<span>Invalidate Cache (all matching)</span>
							</Button>
							<Button
								variant="outline"
								onClick={() => onInvalidateMatching(true)}
								disabled={invalidationPending || tableDeletePending}
								title="Reload every cached record that matches the filter, on any page, from the table's source; each keeps serving its cached copy until its reload is stored"
							>
								<RotateCwIcon />
								<span>Refresh from Source (all matching)</span>
							</Button>
						</>
					)}
				</div>

				<div className="flex space-x-2">
					{filtersToggled && appliedSearchConditions && (
						<Button type="button" variant="ghost" onClick={clearFilters} accessKey="f">
							<FunnelXIcon className="inline-block " />
							<span>
								Clear <u>F</u>ilters
							</span>
						</Button>
					)}
					{filtersToggled && columnFiltersForm.formState.isDirty && (
						<Button variant="default" onClick={applyFilters}>
							<FunnelPlusIcon className="inline-block " />
							Apply Filters
						</Button>
					)}
					{filtersToggled && !appliedSearchConditions && (
						<Button variant="ghost" onClick={hideFilters} accessKey="f">
							<FunnelXIcon className="inline-block " />
							<span>
								Hide <u>F</u>ilters
							</span>
						</Button>
					)}

					{hasKnownPrimaryKey && (
						<Button
							variant="ghost"
							onClick={openAdvancedFilter}
							disabled={schemaRelationshipsLoading || instanceDatabaseMapLoading}
						>
							<ListFilterIcon className="inline-block" />
							{advancedFilterApplied ? 'Edit Advanced Filter' : 'Advanced Filter'}
						</Button>
					)}

					{filtersToggled && !advancedFilterApplied && (
						<Button
							variant="ghost"
							onClick={toggleFilterHelp}
							aria-expanded={filterHelpToggled}
							aria-controls="filter-syntax-help"
						>
							<CircleHelpIcon className="inline-block " />
							Filter Syntax
						</Button>
					)}

					{!filtersToggled && hasPrimaryKey && (
						<Button variant="ghost" onClick={showFilters} accessKey="f">
							<FunnelIcon className="inline-block " />
							<span>
								Show <u>F</u>ilters
							</span>
						</Button>
					)}

					{fullTextIndexes.length > 0 && (
						<Button
							variant="ghost"
							onClick={() => {
								// Readiness changes as indexes rebuild, so read it fresh for each opening.
								void refetchDescribe();
								setIsFullTextSearchOpen(true);
							}}
						>
							<TextSearchIcon className="inline-block" />
							Full-text Search
						</Button>
					)}

					{textVectors.length > 0 && hasKnownPrimaryKey && canReadRecords
						&& offersSearchByText(registrationInfo?.version, !isVersionPending) && (
						<Button
							variant="ghost"
							onClick={() => setVectorSearch({ kind: 'text' })}
						>
							<ScanSearchIcon className="inline-block" />
							Vector Search
						</Button>
					)}

					<Button
						variant="defaultOutline"
						onClick={onRefreshClick}
						disabled={isFetching}
					>
						<RefreshCwIcon aria-label="Refresh table" role="img" />
					</Button>

					<PickColumnsDropdown
						columns={dataTableColumns}
						columnVisibility={columnVisibility}
						setColumnVisibility={setColumnVisibility}
					/>

					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="ghost" size="icon">
								<EllipsisIcon aria-label="Table options" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent side="bottom" align="end">
							{canImportData && hasKnownPrimaryKey && (
								<DropdownMenuItem onClick={onImportDataClicked}>
									<CloudUploadIcon />
									Import Data
								</DropdownMenuItem>
							)}
							<DropdownMenuItem
								onSelect={() => onExportClicked('csv')}
								disabled={isExporting || !hasKnownPrimaryKey || !canReadRecords}
							>
								<CloudDownloadIcon />
								Export CSV
							</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() => onExportClicked('json')}
								disabled={isExporting || !hasKnownPrimaryKey || !canReadRecords}
							>
								<CloudDownloadIcon />
								Export JSON
							</DropdownMenuItem>
							{schemaFileLinks.files.map((schemaFile) => (
								<DropdownMenuItem key={`${schemaFile.project}/${schemaFile.file}`} asChild>
									<SchemaFileLink links={schemaFileLinks} schemaFile={schemaFile} />
								</DropdownMenuItem>
							))}
							<DropdownMenuSeparator />
							<DropdownMenuItem className="focus:bg-primary/70 focus:text-white" onClick={toggleOnlyCached}>
								{onlyIfCached ? <CircleCheckBigIcon className="text-green" /> : <CircleIcon />}
								Only If Cached
								<Link
									to="https://docs.harper.fast/reference/v5/rest/headers#cache-control"
									target="_blank"
									rel="noopener noreferrer"
									onClick={onClickStopPropagation}
								>
									<ExternalLinkIcon />
								</Link>
							</DropdownMenuItem>
							{canManageBrowseInstance
								&& isStaffInstanceOperator
								&& !!instanceId && (
								<DropdownMenuItem
									className="focus:bg-yellow/70 focus:text-white"
									onSelect={onCleanupOrphanBlobs}
									disabled={isCleanupOrphanBlobsPending}
								>
									<BrushCleaningIcon className="text-yellow " />
									Cleanup Orphan Blobs
								</DropdownMenuItem>
							)}
							{canManageBrowseInstance && <DropdownMenuSeparator />}
							{canDropTable && (
								<DropdownMenuItem
									className="focus:bg-red/70 focus:text-white"
									onClick={() => setWatchedValue('ShowDeleteTable', { databaseName, tableName })}
								>
									<TrashIcon className="inline-block " />
									Drop Table
								</DropdownMenuItem>
							)}
							{canManageBrowseInstance
								&& (
									<DropdownMenuItem
										className="focus:bg-red/70 focus:text-white"
										onClick={() => setWatchedValue('ShowDeleteDatabase', { databaseName })}
									>
										<Trash2Icon />
										Drop Database
									</DropdownMenuItem>
								)}
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>
			{filtersToggled && filterHelpToggled && !advancedFilterApplied && <FilterSyntaxHelp id="filter-syntax-help" />}
			{filtersToggled && advancedFilterApplied && appliedSearchConditions && (
				<button
					type="button"
					className="mx-4 mb-2 flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-left text-sm hover:bg-accent"
					onClick={openAdvancedFilter}
					title="Edit the filter"
				>
					<ListFilterIcon className="size-4 shrink-0" />
					<span className="text-muted-foreground shrink-0">Filtered by</span>
					<span className="truncate">{appliedFilterSummary}</span>
				</button>
			)}

			<TableView<Record<string, unknown>>
				primaryKey={primaryKey}
				primaryKeyType={primaryKeyType}
				data={hasPrimaryKey && canReadRecords ? pageRows : NO_ROWS}
				emptyState={canReadRecords
					? (
						<EmptyResultSet
							tableName={tableName}
							hasPrimaryKey={hasPrimaryKey}
							isFiltered={useFilteredList}
							isPastFirstPage={pageIndex > 0}
							recordCount={totalRecords}
							canImportFile={canImportFile}
							canImportUrl={canImportUrl}
							canSeedSample={canSeedSample}
							canSeedRandom={canSeedRandom}
							canAddRecords={canAddRecords}
							onImport={onImportOwnDataClicked}
							onSeed={onSeedDataClicked}
							onAddRecords={onAddClicked}
							onClearFilters={clearFilters}
						/>
					)
					: (
						<p className="p-6 text-center text-sm text-muted-foreground">
							This connection can describe the table but not read its records.
						</p>
					)}
				isFetching={isFetching}
				filtersToggled={filtersToggled && !advancedFilterApplied}
				columns={dataTableColumns}
				columnVisibility={columnVisibility}
				columnSizing={columnSizing}
				setColumnSizing={setColumnSizing}
				onRowClick={onRowClick}
				onColumnClick={onColumnClick}
				rowSelection={rowSelection}
				totalPages={totalPages}
				totalRecords={totalRecords}
				uncountedPage={uncountedPage}
				isEstimatedCount={isEstimatedCount}
				estimatedRange={estimatedRange}
				isExactCountFetching={isExactCountFetching}
				isExactCountError={isExactCountError}
				onRequestExactCount={invalidationPending ? undefined : requestExactCount}
				pageIndex={pageIndex}
				pageSize={pageSize}
				resultSetKey={resultSetKey}
				tableIdentity={tableIdentity}
				columnFiltersForm={columnFiltersForm}
				applyFilters={applyFilters}
				setPageIndex={setPageIndex}
				setPageSize={setPageSize}
			/>
			<EditTableRowModal
				canEditRecords={canEditRecords}
				canDeleteRecords={canDeleteRecords}
				canReplaceRecords={canReplaceRecords}
				replaceBlockedReason={replaceBlockedReason}
				setIsModalOpen={setIsEditModalOpen}
				isModalOpen={isEditModalOpen}
				primaryKey={primaryKey}
				missingPrimaryKey={missingPrimaryKey}
				recordUnavailable={recordUnavailable}
				recordReadError={recordReadError}
				keyTooLarge={keyTooLarge}
				reloadPending={openRecordReloading}
				reloadUnconfirmed={openRecordUnconfirmed}
				onReload={reloadOpenRecord}
				syntheticAttributes={syntheticAttributes}
				blobAttributes={blobAttributes}
				encoding={recordEncoding}
				recordNavigation={recordNavigation}
				data={editorRecords}
				onFindSimilar={editorSeed && (() => setVectorSearch({ kind: 'record', seed: editorSeed }))}
				onSaveChanges={onRecordUpdate}
				onReplaceRecord={onRecordReplace}
				onDeleteRecord={onDeleteRecord}
				isUpdateTableRecordsPending={isUpdateTableRecordsPending || isPutTableRecordsPending}
				isDeleteTableRecordsPending={tableDeletePending}
			/>
			{advancedFilterSeed && (
				<AdvancedFilterDialog
					tableName={tableName}
					initialFilters={advancedFilterSeed}
					fields={advancedFilterFields}
					schema={advancedFilterSchema}
					onApply={applyAdvancedFilter}
					onClear={appliedSearchConditions
						? () => {
							setAdvancedFilterSeed(null);
							clearFilters();
						}
						: undefined}
					onClose={() => {
						setAdvancedFilterSeed(null);
						if (pendingConfirmation?.kind === 'fullScan' && pendingConfirmation.advanced) {
							setPendingConfirmation(null);
						}
					}}
				/>
			)}
			<FullTextSearchDialog
				open={isFullTextSearchOpen && fullTextIndexes.length > 0}
				onOpenChange={setIsFullTextSearchOpen}
				databaseName={databaseName}
				tableName={tableName}
				primaryKey={primaryKey}
				indexes={fullTextIndexes}
				isCluster={!!clusterId && !instanceId}
				isRefreshing={isDescribeFetching}
				onRefresh={() => void refetchDescribe()}
			/>
			{instanceTable && (
				<SimilarRecordsDialog
					// It holds a search by text across closing and reopening, but never across instances or tables.
					key={JSON.stringify([instanceParams.entityId, databaseName, tableName])}
					request={vectorSearch}
					onClose={() => setVectorSearch(undefined)}
					databaseName={databaseName}
					tableName={tableName}
					table={instanceTable}
					primaryKey={primaryKey}
					vectors={vectors}
				/>
			)}
			<AlertDialog
				open={!!confirmationCopy}
				onOpenChange={(open) => {
					if (!open) {
						setPendingConfirmation(null);
					}
				}}
			>
				{confirmationCopy && (
					<AlertDialogContent className="text-popover-foreground">
						<AlertDialogHeader>
							<AlertDialogTitle>{confirmationCopy.title}</AlertDialogTitle>
							<AlertDialogDescription>{confirmationCopy.description}</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								className={confirmationCopy.variant ? buttonVariants({ variant: confirmationCopy.variant }) : undefined}
								onClick={onConfirmed}
							>
								{confirmationCopy.action}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
		</>
	);
}

function describeConfirmation(
	confirmation: PendingConfirmation,
	databaseName: string,
	tableName: string,
): { title: string; description: string; action: string; variant?: 'destructive' | 'warning' } {
	switch (confirmation.kind) {
		case 'fullScan':
			return { ...fullScanQuestion(tableName, confirmation.scans), action: 'Scan anyway' };
		case 'cleanupOrphanBlobs':
			return {
				title: 'Clean up orphan blobs?',
				description: `This starts an orphan blob cleanup for the "${databaseName}" database.`,
				action: 'Clean Up',
				variant: 'warning',
			};
		case 'deleteSelected': {
			const records = pluralize(confirmation.hashValues.length, 'record', 'records');
			return {
				title: `Delete ${records} from "${tableName}"?`,
				description: `The ${records} will be permanently deleted.`,
				action: 'Delete',
				variant: 'destructive',
			};
		}
		case 'invalidateMatching': {
			const matching = `every cached record in "${tableName}" that matches the filter`;
			const selected = `Harper selects the records it holds a cached copy of where ${
				describeInvalidateConditions(confirmation.conditions)
			}, on every page, not only this one.`;
			return confirmation.refresh
				? {
					title: `Refresh ${matching} from the source?`,
					description: `${selected} It reloads each from the table's source and serves its cached copy until the `
						+ `reload is stored. ${RECORD_GONE_FROM_SOURCE} On a cluster, only the node Studio reaches selects and `
						+ 'reloads them.',
					action: 'Refresh',
				}
				: {
					title: `Invalidate ${matching}?`,
					description: `${selected} The next read of each, other than an Only If Cached one, waits for the table's `
						+ `source. ${RECORD_GONE_FROM_SOURCE}`,
					action: 'Invalidate',
					variant: 'warning',
				};
		}
		case 'invalidateSelected': {
			const records = pluralize(confirmation.hashValues.length, 'record', 'records');
			const discarded = RECORD_GONE_FROM_SOURCE;
			return confirmation.refresh
				? {
					title: `Refresh ${records} in "${tableName}" from the source?`,
					description:
						`Harper reloads the ${records} from the table's source. Until each reload is stored, a record that still `
						+ `has a cached copy is served from it. ${discarded} On a cluster, only the node Studio reaches reloads them.`,
					action: 'Refresh',
				}
				: {
					title: `Invalidate ${records} in "${tableName}"?`,
					description:
						`The next read of each record, other than an Only If Cached one, waits for the table's source. ${discarded}`,
					action: 'Invalidate',
					variant: 'warning',
				};
		}
	}
}

const RECORD_GONE_FROM_SOURCE = 'A record the source no longer has is removed from the cache.';

const COMPARATOR_LABELS: Record<string, string> = {
	equals: '=',
	not_equal: '≠',
	greater_than: '>',
	greater_than_equal: '≥',
	less_than: '<',
	less_than_equal: '≤',
	contains: 'contains',
	starts_with: 'starts with',
	ends_with: 'ends with',
	between: 'between',
};

function describeInvalidateConditions(conditions: InvalidateFilter[]): string {
	return conditions.map((filter) => describeInvalidateFilter(filter, conditions.length > 1)).join(' and ');
}

function describeInvalidateFilter(filter: InvalidateFilter, nested: boolean): string {
	if ('conditions' in filter) {
		const text = filter.conditions.map((child) => describeInvalidateFilter(child, true)).join(` ${filter.operator} `);
		return nested && filter.conditions.length > 1 ? `(${text})` : text;
	}
	const describeValue = (value: unknown): string =>
		Array.isArray(value)
			? `[${value.map(describeValue).join(', ')}]`
			: typeof value === 'string'
			? JSON.stringify(value)
			: String(value);
	// a composite key is an array too, so only a range reads as two values
	const operand = filter.comparator === 'between' && Array.isArray(filter.value)
		? filter.value.map(describeValue).join(' and ')
		: describeValue(filter.value);
	return `${filter.attribute} ${COMPARATOR_LABELS[filter.comparator] ?? filter.comparator} ${operand}`;
}

function toastWriteSuccess(title: string, confirmedByReadBack: number | undefined) {
	if (confirmedByReadBack === undefined) {
		toast.success(title);
		return;
	}
	toast.success(title, { description: describeConfirmedByReadBack(confirmedByReadBack) });
}
