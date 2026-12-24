/**
 * @vitest-environment jsdom
 */
import type { SchemaRelationshipMap } from '@/features/instance/databases/functions/schemaRelationships';
import { InstanceDatabaseMap, InstanceTable } from '@/integrations/api/api.patch';
import { searchByIdInvalidationKey } from '@/integrations/api/instance/database/getSearchById';
import { holdUnconfirmedRecords } from '@/integrations/api/instance/database/invalidateTableRecords';
import {
	CONFIRMED_BY_READ_BACK,
	describeConfirmedByReadBack,
	READ_BACK_TIMEOUT_MS,
	type ReadBack,
	settleByReadBack,
} from '@/integrations/api/instance/database/readBackWrite';
import {
	ReadBackInconclusiveError,
	UnconfirmedWriteError,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseTableView } from './DatabaseTableView';
import type { TableRowSelection } from './TableView';

// The dropdown's own permission gate is the thing under test; every other permission hook just
// needs a fixed answer so the toolbar around it renders without pulling in the auth store/router.
const permissionState = vi.hoisted(() => ({
	canManageBrowseInstance: true,
	canImportFromFile: true,
	allowedSources: ['csv-data', 'csv-url', 'json-records'] as string[],
	canDeleteRecords: true,
	canInvalidateRecords: false,
	readDenied: false,
	componentFileAccess: true as boolean | undefined,
}));

// Stable references: the component keys effects off these objects' identity, and the real
// router hooks only produce a new one when params/search actually change.
const routerState = vi.hoisted(() => ({ params: {} as Record<string, string>, search: {} }));

vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useStudioConfiguration: () => ({ configuration: { navigation: {} }, isPending: false }),
}));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => routerState.params,
	useSearch: () => routerState.search,
	Link: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

const instanceClientState = vi.hoisted(() => ({ entityId: 'instance-1' }));

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({
		entityId: instanceClientState.entityId,
		instanceClient: {},
		entityType: 'instance',
	}),
}));

const staffState = vi.hoisted(() => ({ isInstanceOperator: false }));

vi.mock('@/hooks/useAuth', () => ({
	useStaffPermission: () => staffState.isInstanceOperator,
}));

const cleanupOrphanBlobs = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
vi.mock('@/integrations/api/instance/database/cleanupOrphanBlobs', () => ({
	useCleanupOrphanBlobsMutation: () => ({ mutate: cleanupOrphanBlobs.mutate, isPending: cleanupOrphanBlobs.isPending }),
}));

vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: () => true,
	useInstanceOperationAccess: (operation: string) =>
		operation !== 'get_component_file' || permissionState.componentFileAccess,
}));
vi.mock('@/hooks/usePermissions', () => ({
	useInstanceSchemaTableReadDenied: () => permissionState.readDenied,
	useInstanceBrowseManagePermission: () => permissionState.canManageBrowseInstance,
	useInstanceImportDataPermission: () => true,
	useInstanceImportCapabilities: () => ({
		methods: { sample: true, file: permissionState.canImportFromFile, url: true },
		allowsSource: (kind: string) => permissionState.allowedSources.includes(kind),
		allowsDestination: () => true,
	}),
	useInstanceSchemaTablePermission: (_entityId: string, _database: string, _table: string, action: string) =>
		action === 'delete' ? permissionState.canDeleteRecords : true,
	useInstanceTablePutPermission: () => true,
	useInstanceTableInvalidatePermission: () => permissionState.canInvalidateRecords,
}));

// The empty state fires its launches through the watcher; capture them without replacing the module
// (`useWatchedValue` is still read elsewhere in this tree).
const watchedValues = vi.hoisted(() => ({ calls: [] as [string, unknown][] }));

vi.mock('@/lib/events/watcher', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/lib/events/watcher')>();
	return {
		...actual,
		setWatchedValue: (key: string, value: unknown) => {
			watchedValues.calls.push([key, value]);
		},
	};
});

// The grid and row editor aren't what this file pins -- swap them for stubs so a render doesn't
// need real table data or a Radix Dialog. TableView's stub keeps its props, so a test can still
// show the grid was built from the schema this render actually had.
const tableViewColumns = vi.hoisted(() => ({ current: [] as { accessorKey?: string }[] }));
// The stub also hands back the selection wiring, so a test can tick rows the way the real grid
// would and then assert on the toolbar the selection drives.
const tableViewSelection = vi.hoisted(() => ({
	current: undefined as TableRowSelection | undefined,
}));
const tableViewResultSet = vi.hoisted(() => ({ current: '' }));
const tableViewData = vi.hoisted(() => ({ current: undefined as unknown[] | undefined }));
const tableViewRowClick = vi.hoisted(() => ({
	current: undefined as ((row: { index: number; original: Record<string, unknown> }) => void) | undefined,
}));
const tableViewExactCount = vi.hoisted(() => ({ current: undefined as (() => void) | undefined }));
const tableViewTotal = vi.hoisted(() => ({ current: undefined as number | undefined }));

// Only the component is stubbed: `rowSelectionKey` is the real helper deciding which rows this
// component can address, and the derived-selection tests below turn on it behaving as shipped.
vi.mock('./TableView', async (importOriginal) => ({
	...await importOriginal<typeof import('./TableView')>(),
	TableView: (
		{ columns, data, emptyState, onRowClick, rowSelection, resultSetKey, onRequestExactCount, totalRecords }: {
			columns: { accessorKey?: string }[];
			data?: unknown[];
			emptyState?: React.ReactNode;
			onRowClick?: (row: { index: number; original: Record<string, unknown> }) => void;
			rowSelection?: TableRowSelection;
			resultSetKey: string;
			onRequestExactCount?: () => void;
			totalRecords?: number;
		},
	) => {
		tableViewExactCount.current = onRequestExactCount;
		tableViewTotal.current = totalRecords;
		tableViewColumns.current = columns;
		tableViewRowClick.current = onRowClick;
		tableViewSelection.current = rowSelection;
		tableViewResultSet.current = resultSetKey;
		tableViewData.current = data;
		// Rendering the slot is what lets a test follow a card click through to the launch it fires.
		return <>{emptyState}</>;
	},
}));

// Only the mutation hook is stubbed: `describeIncompleteDelete` is the real thing under test when a
// response comes back partial or unreadable, so it must stay the module's own implementation.
const deleteRecords = vi.hoisted(() => ({
	mutate: vi.fn(),
	isPending: false,
	tablePending: false,
	pendingTable: undefined as unknown[] | undefined,
}));
vi.mock('@/integrations/api/instance/database/deleteTableRecords', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/database/deleteTableRecords')>(),
	useDeleteTableRecords: () => ({ mutate: deleteRecords.mutate, isPending: deleteRecords.isPending }),
	useTableDeletePending: (...table: unknown[]) => {
		deleteRecords.pendingTable = table;
		return deleteRecords.tablePending;
	},
}));
const invalidateRecords = vi.hoisted(() => ({
	mutate: vi.fn(),
	pendingIds: [] as (unknown[] | undefined)[],
	settledTable: undefined as unknown[] | undefined,
	settle: (() => {}) as (request?: unknown, error?: unknown) => void,
}));
vi.mock('@/integrations/api/instance/database/invalidateTableRecords', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/database/invalidateTableRecords')>(),
	useInvalidateTableRecords: () => ({ mutate: invalidateRecords.mutate }),
	useRecordsBeingInvalidated: () => invalidateRecords.pendingIds,
	useInvalidationSettled: (
		entityId: string,
		databaseName: string,
		tableName: string,
		onSettled: (request?: unknown, error?: unknown) => void,
	) => {
		invalidateRecords.settledTable = [entityId, databaseName, tableName];
		invalidateRecords.settle = onSettled;
	},
}));
const searchById = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/api/instance/database/getSearchById', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/database/getSearchById')>(),
	searchById,
}));
vi.mock('./PickColumnsDropdown', () => ({ PickColumnsDropdown: () => null }));
interface EditorProps {
	syntheticAttributes?: string[];
	keyTooLarge?: boolean;
	reloadPending?: boolean;
	reloadUnconfirmed?: boolean;
	onReload?: () => void;
	recordUnavailable?: boolean;
	recordReadError?: string;
	data?: unknown;
	isDeleteTableRecordsPending?: boolean;
	onSaveChanges?: (records: Record<string, unknown>[]) => void;
}
const editorProps = vi.hoisted(() => ({} as EditorProps));
vi.mock('../modals/EditTableRowModal', () => ({
	EditTableRowModal: (props: EditorProps) => {
		Object.assign(editorProps, props);
		return null;
	},
}));
// `describeIncompleteUpdate` stays real for the same reason as the delete's.
const updateRecords = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('@/integrations/api/instance/database/updateTableRecords', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/database/updateTableRecords')>(),
	useUpdateTableRecords: () => ({ mutate: updateRecords.mutate, isPending: false }),
}));

// describe_table is the table's own schema fetch; every other query this component reads is
// irrelevant to the menu and comes back empty. Matching by queryKey (rather than mocking each
// `get*QueryOptions` builder) keeps the real gating logic -- which reads `instanceDatabaseMap`
// straight from props -- exercised as written.
const describeTableData = vi.hoisted(() => ({ current: undefined as InstanceTable | undefined }));
// The rows the grid is showing. Selection is DERIVED from these, so a test can move a checked row
// off the page the way an invalidation or a focus refetch does.
const pageRows = vi.hoisted(() => ({ current: [] as Record<string, unknown>[] }));
const schemaRelationshipMap = vi.hoisted(() => ({ current: undefined as SchemaRelationshipMap | undefined }));
const registrationVersion = vi.hoisted(() => ({ current: undefined as string | undefined }));
const recordQueries = vi.hoisted(() => ({
	enabled: [] as unknown[],
	schemaDiscoveryEnabled: [] as unknown[],
	searchByIdIds: [] as unknown[],
	searchByIdEnabled: [] as unknown[],
	searchById: undefined as
		| { data?: unknown; isFetching: boolean; isError: boolean }
		| undefined,
	searchByIdKey: undefined as readonly unknown[] | undefined,
	countEnabled: [] as unknown[],
	countRefetch: vi.fn(),
	exactCount: undefined as number | undefined,
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@tanstack/react-query')>();
	return {
		...actual,
		useQuery: (options: { queryKey: readonly unknown[]; enabled?: unknown }) => {
			if (options.queryKey.some((part) => part === 'search_by_value' || part === 'search_by_conditions')) {
				recordQueries.enabled.push(options.enabled);
			}
			if (options.queryKey.includes('schema-relationships')) {
				recordQueries.schemaDiscoveryEnabled.push(options.enabled);
			}
			if (options.queryKey.includes('record_count')) {
				recordQueries.countEnabled.push(options.enabled);
				return {
					data: recordQueries.exactCount,
					isFetching: false,
					isError: false,
					refetch: recordQueries.countRefetch,
				};
			}
			const isRecordLookup = options.queryKey[1] === searchByIdInvalidationKey('', '', '')[1];
			if (isRecordLookup) {
				recordQueries.searchByIdIds.push(options.queryKey[searchByIdInvalidationKey('', '', '').length]);
				recordQueries.searchByIdEnabled.push(options.enabled);
				recordQueries.searchByIdKey = options.queryKey;
			}
			return options.queryKey.includes('describe_table')
				? { data: describeTableData.current, isFetching: false, isError: false }
				: options.queryKey.includes('search_by_value')
				? { data: { data: pageRows.current }, isFetching: false, isError: false }
				: options.queryKey.includes('schema-relationships')
				? { data: schemaRelationshipMap.current, isFetching: false, isError: false }
				: isRecordLookup && recordQueries.searchById
				? recordQueries.searchById
				: options.queryKey.includes('registration_info')
				? { data: registrationVersion.current && { version: registrationVersion.current }, isPending: false }
				: { data: undefined, isFetching: false, isError: false, refetch: vi.fn() };
		},
	};
});

// Radix's dropdown opens on pointerdown and probes pointer-capture APIs jsdom doesn't implement.
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
	if (typeof window.PointerEvent === 'undefined') {
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	}
});

afterEach(() => {
	cleanup();
	permissionState.canManageBrowseInstance = true;
	permissionState.canImportFromFile = true;
	permissionState.allowedSources = ['csv-data', 'csv-url', 'json-records'];
	permissionState.canDeleteRecords = true;
	permissionState.canInvalidateRecords = false;
	registrationVersion.current = undefined;
	invalidateRecords.mutate.mockReset();
	permissionState.readDenied = false;
	permissionState.componentFileAccess = true;
	recordQueries.enabled = [];
	recordQueries.schemaDiscoveryEnabled = [];
	recordQueries.searchByIdIds = [];
	recordQueries.searchByIdEnabled = [];
	recordQueries.searchById = undefined;
	recordQueries.countEnabled = [];
	recordQueries.exactCount = undefined;
	recordQueries.searchByIdKey = undefined;
	recordQueries.countRefetch = vi.fn();
	tableViewRowClick.current = undefined;
	tableViewExactCount.current = undefined;
	invalidateRecords.pendingIds = [];
	invalidateRecords.settledTable = undefined;
	invalidateRecords.settle = () => {};
	tableViewColumns.current = [];
	tableViewSelection.current = undefined;
	tableViewResultSet.current = '';
	tableViewData.current = undefined;
	instanceClientState.entityId = 'instance-1';
	pageRows.current = [];
	schemaRelationshipMap.current = undefined;
	for (const key of Object.keys(editorProps)) {
		delete editorProps[key as keyof EditorProps];
	}
	watchedValues.calls = [];
	deleteRecords.mutate.mockReset();
	deleteRecords.isPending = false;
	deleteRecords.tablePending = false;
	updateRecords.mutate.mockReset();
	searchById.mockReset();
	cleanupOrphanBlobs.mutate.mockReset();
	cleanupOrphanBlobs.isPending = false;
	routerState.params = {};
	staffState.isInstanceOperator = false;
	vi.restoreAllMocks();
});

const question = (name: string | RegExp) => screen.queryByRole('alertdialog', { name });
const answer = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

const dogTable = {
	attributes: [{ attribute: 'id', type: 'string', is_primary_key: true, indexed: true }],
	primary_key: 'id',
} as unknown as InstanceTable;

function renderView(
	{ instanceDatabaseMap, rows }: { instanceDatabaseMap?: InstanceDatabaseMap; rows?: Record<string, unknown>[] } = {},
) {
	describeTableData.current = dogTable;
	pageRows.current = rows ?? [{ id: 'abc' }, { id: 'def' }, { id: 1 }, { id: 2 }, { id: 3 }, { id: 'a' }, { id: 'b' }];
	const queryClient = new QueryClient();
	return {
		queryClient,
		...render(
			<QueryClientProvider client={queryClient}>
				<DatabaseTableView databaseName="data" tableName="dog" instanceDatabaseMap={instanceDatabaseMap} />
			</QueryClientProvider>,
		),
	};
}

function openTableOptions() {
	fireEvent.pointerDown(screen.getByRole('button', { name: /table options/i }), { button: 0, ctrlKey: false });
}

const exportCsvItem = () => screen.queryByRole('menuitem', { name: 'Export CSV' });
const importDataItem = () => screen.queryByRole('menuitem', { name: 'Import Data' });
const dropTableItem = () => screen.queryByRole('menuitem', { name: 'Drop Table' });
const dropDatabaseItem = () => screen.queryByRole('menuitem', { name: 'Drop Database' });

function isDisabled(el: HTMLElement) {
	return el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');
}

describe('DatabaseTableView table options menu', () => {
	// Both actions live in the menu at every width -- no toolbar button duplicates them, and no
	// width-conditional class hides either entry. No Tailwind runs under jsdom, so the width classes
	// are asserted by name rather than by computed visibility.
	it('offers Import Data and Export CSV only as menu entries, at every width', () => {
		renderView();

		expect(screen.queryByRole('button', { name: 'Import Data' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();

		openTableOptions();

		for (const item of [importDataItem()!, exportCsvItem()!]) {
			expect(item).not.toBeNull();
			expect([...item.classList].filter((name) => /(^|:)hidden$/.test(name))).toEqual([]);
		}
	});

	// `describe_all` (the map) can be slower or unreachable for a role whose allowlist grants
	// describe_table + search but not describe_all -- the trigger must not gate on it, or Export
	// CSV becomes unreachable for that role.
	it('is not disabled and offers Export CSV and Import Data while the database map is absent', () => {
		renderView({ instanceDatabaseMap: undefined });

		const trigger = screen.getByRole('button', { name: /table options/i });
		expect(trigger.hasAttribute('disabled')).toBe(false);

		openTableOptions();

		expect(exportCsvItem()).not.toBeNull();
		expect(isDisabled(exportCsvItem()!.closest('[role="menuitem"]')!)).toBe(false);
		expect(importDataItem()).not.toBeNull();

		// The grid came up from describe_table on its own, so this is a table the user can read and
		// therefore expects to be able to export -- not a half-loaded view.
		expect(tableViewColumns.current.map(({ accessorKey }) => accessorKey)).toContain('id');
	});

	// Whether another table would remain is something only the map can answer, so Drop Table waits
	// for it. Drop Database never needed the map -- it acts on the database named by the route.
	it('withholds Drop Table but keeps Drop Database while the database map is absent', () => {
		renderView({ instanceDatabaseMap: undefined });

		openTableOptions();

		expect(dropTableItem()).toBeNull();
		expect(dropDatabaseItem()).not.toBeNull();
	});

	// A resolved map that doesn't list this database is just as uninformative as no map at all --
	// counting its (zero) tables would otherwise read as "not the last one".
	it('withholds Drop Table when the map resolved without this database', () => {
		renderView({ instanceDatabaseMap: { other: { cat: {} } } as never });

		openTableOptions();

		expect(dropTableItem()).toBeNull();
	});

	it('offers Drop Table and Drop Database once the map resolves, for a role that can manage', () => {
		renderView({ instanceDatabaseMap: { data: { dog: {}, cat: {} } } as never });

		openTableOptions();

		expect(dropTableItem()).not.toBeNull();
		expect(dropDatabaseItem()).not.toBeNull();
	});

	it('offers neither drop entry to a role that cannot manage', () => {
		permissionState.canManageBrowseInstance = false;
		renderView({ instanceDatabaseMap: { data: { dog: {}, cat: {} } } as never });

		openTableOptions();

		expect(dropTableItem()).toBeNull();
		expect(dropDatabaseItem()).toBeNull();
		expect(exportCsvItem()).not.toBeNull();
	});

	// Dropping the last table in a database is really dropping the database, so that entry alone
	// covers it -- Drop Table would leave nothing to drop.
	it('offers only Drop Database when this is the only table in the database', () => {
		renderView({ instanceDatabaseMap: { data: { dog: {} } } as never });

		openTableOptions();

		expect(dropTableItem()).toBeNull();
		expect(dropDatabaseItem()).not.toBeNull();
	});
});

describe('DatabaseTableView empty state', () => {
	const importCard = () => screen.getByRole('button', { name: /Import your data/ });
	const seedCard = () => screen.getByRole('button', { name: /Seed some data/ });
	const launches = () => watchedValues.calls.filter(([key]) => key === 'ShowImportData').map(([, value]) => value);

	it('launches the import modal on a file import from the Import card', () => {
		renderView();
		fireEvent.click(importCard());
		expect(launches()).toEqual([{ databaseName: 'data', tableName: 'dog', method: 'file' }]);
	});

	it('falls back to the URL method when files are not a granted source', () => {
		permissionState.canImportFromFile = false;
		renderView();
		fireEvent.click(importCard());
		expect(launches()).toEqual([{ databaseName: 'data', tableName: 'dog', method: 'url' }]);
	});

	it('launches the same modal on sample data from the Seed card', () => {
		renderView();
		fireEvent.click(seedCard());
		expect(launches()).toEqual([{ databaseName: 'data', tableName: 'dog', method: 'sample' }]);
	});

	// `dogTable` is primary-key only, so random records have nothing to model. With bundled datasets
	// denied too, Seed would open a dropdown with nothing in it -- an insert-only role's dead end.
	it('withholds Seed when no dataset and no random records are available', () => {
		permissionState.allowedSources = ['json-records'];
		renderView();
		expect(screen.queryByRole('button', { name: /Seed some data/ })).toBeNull();
		expect(screen.getByRole('button', { name: /Import your data/ })).toBeTruthy();
	});
});

describe('DatabaseTableView bulk delete', () => {
	const deleteSelectedButton = () => screen.queryByRole('button', { name: /Delete Selected/ });

	function selectRecords(keys: unknown[]) {
		// Drive the real selection state through the grid's own callbacks rather than setting it
		// from outside, so the toolbar is reacting to what a user ticking checkboxes produces.
		for (const key of keys) {
			act(() => tableViewSelection.current!.toggleRow(key));
		}
	}

	it('offers nothing until a row is selected, then names how many', () => {
		renderView();
		expect(deleteSelectedButton()).toBeNull();

		selectRecords(['abc']);

		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (1)');
		// The danger border is the whole point of the variant; tailwind-merge would have dropped it
		// if the button had been given a conflicting one.
		expect(deleteSelectedButton()!.classList.contains('border-destructive')).toBe(true);

		selectRecords(['def']);

		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (2)');
	});

	it('deletes every selected key once confirmed, then clears the selection', () => {
		renderView();
		selectRecords(['abc', 'def']);

		fireEvent.click(deleteSelectedButton()!);
		expect(deleteRecords.mutate).not.toHaveBeenCalled();
		expect(question('Delete 2 records from "dog"?')).not.toBeNull();
		answer('Delete');

		expect(question(/^Delete/)).toBeNull();
		expect(deleteRecords.mutate).toHaveBeenCalledTimes(1);
		const [payload, handlers] = deleteRecords.mutate.mock.calls[0];
		// Raw primary-key values, not stringified row ids -- `delete` addresses records by the value
		// stored under the primary key.
		expect(payload).toMatchObject({ databaseName: 'data', tableName: 'dog', hashValues: ['abc', 'def'] });

		act(() => handlers.onSuccess({}));

		expect(deleteSelectedButton()).toBeNull();
	});

	it('never deletes a key the grid may have rounded', () => {
		renderView({ rows: [{ id: 'abc' }, { id: 2 ** 53 + 2 }] });
		// `rowSelectionKey` keeps the rounded row out of the selection, so only 'abc' is selected.
		selectRecords(['abc', 2 ** 53 + 2]);

		fireEvent.click(deleteSelectedButton()!);
		expect(question('Delete 1 record from "dog"?')).not.toBeNull();
		answer('Delete');

		expect(deleteRecords.mutate.mock.calls[0][0]).toMatchObject({ hashValues: ['abc'] });
	});

	it('does not delete anything when the confirmation is declined', () => {
		renderView();
		selectRecords(['abc']);

		fireEvent.click(deleteSelectedButton()!);
		answer('Cancel');

		expect(question(/^Delete/)).toBeNull();
		expect(deleteRecords.mutate).not.toHaveBeenCalled();
		// The selection survives a declined confirmation -- the user backed out of the delete, not
		// out of the rows they had picked.
		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (1)');
	});

	it('withholds the selection column from a role that cannot delete records', () => {
		permissionState.canDeleteRecords = false;
		renderView();
		expect(tableViewSelection.current).toBeUndefined();
	});
});

describe('DatabaseTableView cache invalidation', () => {
	const invalidateButton = () => screen.queryByRole('button', { name: /Invalidate Cache/ });
	const refreshButton = () => screen.queryByRole('button', { name: /Refresh from Source/ });

	function selectRecords(keys: unknown[]) {
		for (const key of keys) {
			act(() => tableViewSelection.current!.toggleRow(key));
		}
	}

	it('offers both actions for a selection, to a role that can invalidate but not delete', () => {
		permissionState.canDeleteRecords = false;
		permissionState.canInvalidateRecords = true;
		renderView();
		expect(invalidateButton()).toBeNull();

		selectRecords(['abc']);

		expect(invalidateButton()!.textContent).toContain('Invalidate Cache (1)');
		expect(refreshButton()!.textContent).toContain('Refresh from Source (1)');
		expect(screen.queryByRole('button', { name: /Delete Selected/ })).toBeNull();
	});

	it('invalidates the selected keys once confirmed, then clears the selection', () => {
		permissionState.canInvalidateRecords = true;
		renderView();
		selectRecords(['abc', 'def']);

		fireEvent.click(invalidateButton()!);
		expect(invalidateRecords.mutate).not.toHaveBeenCalled();
		expect(question('Invalidate 2 records in "dog"?')).not.toBeNull();
		answer('Invalidate');

		const [payload] = invalidateRecords.mutate.mock.calls[0];
		expect(payload).toMatchObject({ databaseName: 'data', tableName: 'dog', ids: ['abc', 'def'], refresh: false });
		expect(invalidateButton()).not.toBeNull();
		act(() => invalidateRecords.settle());

		expect(invalidateButton()).toBeNull();
	});

	it("doesn't send a confirmed cache action once a delete on the table has started", () => {
		permissionState.canInvalidateRecords = true;
		const failed = vi.spyOn(toast, 'error').mockImplementation(() => '');
		const { rerender } = renderView();
		selectRecords(['abc']);
		fireEvent.click(refreshButton()!);

		deleteRecords.tablePending = true;
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);
		answer('Refresh');

		expect(invalidateRecords.mutate).not.toHaveBeenCalled();
		expect(failed).toHaveBeenCalledWith("A delete on this table hasn't finished", expect.anything());
	});

	it('refreshes from the source once confirmed', () => {
		permissionState.canInvalidateRecords = true;
		renderView();
		selectRecords(['abc']);

		fireEvent.click(refreshButton()!);
		expect(question('Refresh 1 record in "dog" from the source?')).not.toBeNull();
		answer('Refresh');

		expect(invalidateRecords.mutate.mock.calls[0][0]).toMatchObject({ ids: ['abc'], refresh: true });
	});

	it('sends nothing when the confirmation is declined', () => {
		permissionState.canInvalidateRecords = true;
		renderView();
		selectRecords(['abc']);

		fireEvent.click(refreshButton()!);
		answer('Cancel');

		expect(invalidateRecords.mutate).not.toHaveBeenCalled();
		expect(refreshButton()!.textContent).toContain('Refresh from Source (1)');
	});

	it('drops the question once its rows leave the screen', () => {
		permissionState.canInvalidateRecords = true;
		const { rerender } = renderView({ rows: [{ id: 'abc' }, { id: 'def' }] });
		selectRecords(['abc']);
		fireEvent.click(invalidateButton()!);
		expect(question('Invalidate 1 record in "dog"?')).not.toBeNull();

		pageRows.current = [{ id: 'def' }, { id: 'ghi' }];
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);

		expect(question(/^Invalidate/)).toBeNull();
		expect(invalidateRecords.mutate).not.toHaveBeenCalled();
	});

	it('listens for the settling requests of the table it shows', () => {
		permissionState.canInvalidateRecords = true;
		const { rerender } = renderView();
		expect(invalidateRecords.settledTable).toEqual(['instance-1', 'data', 'dog']);

		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="cat" />
			</QueryClientProvider>,
		);

		expect(invalidateRecords.settledTable).toEqual(['instance-1', 'data', 'cat']);
	});

	it('holds both actions while one is still running on this table', () => {
		permissionState.canInvalidateRecords = true;
		invalidateRecords.pendingIds = [['abc']];
		renderView();
		selectRecords(['def']);

		expect((invalidateButton() as HTMLButtonElement).disabled).toBe(true);
		expect((refreshButton() as HTMLButtonElement).disabled).toBe(true);
	});

	it('holds Delete Selected while a cache action runs on this table, and the cache actions while a delete on it runs', () => {
		permissionState.canInvalidateRecords = true;
		invalidateRecords.pendingIds = [['abc']];
		const { rerender } = renderView();
		selectRecords(['def']);
		const deleteSelectedButton = () => screen.getByRole('button', { name: /Delete Selected/ }) as HTMLButtonElement;
		expect(deleteSelectedButton().disabled).toBe(true);

		invalidateRecords.pendingIds = [];
		deleteRecords.tablePending = true;
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);

		expect(deleteRecords.pendingTable).toEqual(['instance-1', 'data', 'dog']);
		expect(editorProps.isDeleteTableRecordsPending).toBe(true);
		expect(deleteSelectedButton().disabled).toBe(true);
		expect((invalidateButton() as HTMLButtonElement).disabled).toBe(true);
		expect((refreshButton() as HTMLButtonElement).disabled).toBe(true);
	});

	it('opens a record it is still reloading read-only, and only that record', () => {
		permissionState.canInvalidateRecords = true;
		invalidateRecords.pendingIds = [['abc']];
		renderView();

		act(() => tableViewRowClick.current!({ index: 0, original: { id: 'abc' } }));
		expect(editorProps.reloadPending).toBe(true);

		act(() => tableViewRowClick.current!({ index: 1, original: { id: 'def' } }));
		expect(editorProps.reloadPending).toBe(false);
	});

	it('opens any record read-only while a request by conditions runs, since it may reach any of them', () => {
		permissionState.canInvalidateRecords = true;
		invalidateRecords.pendingIds = [undefined];
		renderView();

		act(() => tableViewRowClick.current!({ index: 1, original: { id: 'def' } }));

		expect(editorProps.reloadPending).toBe(true);
	});

	it('turns the exact count off when a cache action is sent, and shows the estimate rather than its old total', () => {
		permissionState.canInvalidateRecords = true;
		recordQueries.exactCount = 123_456;
		renderView();
		act(() => tableViewExactCount.current!());
		expect(recordQueries.countEnabled.at(-1)).toBe(true);
		expect(tableViewTotal.current).toBe(123_456);

		selectRecords(['abc']);
		fireEvent.click(invalidateButton()!);
		answer('Invalidate');

		expect(invalidateRecords.mutate).toHaveBeenCalledTimes(1);
		expect(recordQueries.countEnabled.at(-1)).toBe(false);
		expect(tableViewTotal.current).not.toBe(123_456);
	});

	it('turns an exact count asked for again during the request off when it settles', () => {
		permissionState.canInvalidateRecords = true;
		renderView();
		act(() => tableViewExactCount.current!());
		expect(recordQueries.countEnabled.at(-1)).toBe(true);

		act(() => invalidateRecords.settle({ ids: ['abc'] }, undefined));

		expect(recordQueries.countEnabled.at(-1)).toBe(false);
	});

	it('offers no exact count while a cache action runs, and hides the total a count had before it', () => {
		permissionState.canInvalidateRecords = true;
		recordQueries.exactCount = 123_456;
		const { queryClient, rerender } = renderView();
		act(() => tableViewExactCount.current!());
		expect(tableViewTotal.current).toBe(123_456);

		// sent from another view, so this one's send did not turn the count off
		invalidateRecords.pendingIds = [['abc']];
		rerender(
			<QueryClientProvider client={queryClient}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);

		expect(tableViewExactCount.current).toBeUndefined();
		expect(recordQueries.countEnabled.at(-1)).toBe(false);
		expect(tableViewTotal.current).not.toBe(123_456);
	});

	describe('after a cache action Harper did not answer', () => {
		const openRow = (id: string, index: number) => act(() => tableViewRowClick.current!({ index, original: { id } }));
		const closeEditor = () =>
			act(() => (editorProps as { setIsModalOpen: (open: boolean) => void }).setIsModalOpen(false));
		const hold = (queryClient: QueryClient, ids: unknown[] | undefined, tableName = 'dog') =>
			act(() =>
				holdUnconfirmedRecords(queryClient, invalidateRecords.settledTable![0] as string, 'data', tableName, ids)
			);
		const viewOf = (queryClient: QueryClient, tableName: string) => (
			<QueryClientProvider client={queryClient}>
				<DatabaseTableView databaseName="data" tableName={tableName} />
			</QueryClientProvider>
		);
		const valid = { data: [{ id: 'abc' }] };
		// The open record's lookup, in the view's own client, answered by the test.
		async function seedLookup(queryClient: QueryClient) {
			const lookup = { answer: () => Promise.resolve<unknown>(valid), key: recordQueries.searchByIdKey! };
			await queryClient.prefetchQuery({ queryKey: lookup.key, queryFn: () => lookup.answer(), retry: false });
			return lookup;
		}
		function deferred() {
			let settle!: (value: unknown) => void;
			const promise = new Promise<unknown>((resolve) => (settle = resolve));
			return { promise, settle };
		}
		const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

		it('opens a record it named read-only, after a reopen too, until the user reads it again', async () => {
			permissionState.canInvalidateRecords = true;
			const { queryClient } = renderView();
			openRow('abc', 0);
			await seedLookup(queryClient);

			hold(queryClient, ['def']);
			expect(editorProps.reloadUnconfirmed).toBe(false);
			hold(queryClient, ['abc']);
			expect(editorProps.reloadUnconfirmed).toBe(true);
			closeEditor();
			openRow('abc', 0);
			expect(editorProps.reloadUnconfirmed).toBe(true);

			act(() => editorProps.onReload!());
			await settled();
			expect(editorProps.reloadUnconfirmed).toBe(false);
		});

		it('holds every record after a request by conditions, one opened after it settled included', () => {
			permissionState.canInvalidateRecords = true;
			const { queryClient } = renderView();

			hold(queryClient, undefined);
			openRow('def', 1);
			expect(editorProps.reloadUnconfirmed).toBe(true);
			openRow('abc', 0);
			expect(editorProps.reloadUnconfirmed).toBe(true);
		});

		it('keeps the hold across a visit to another table, judging a reread by its own lookup', async () => {
			permissionState.canInvalidateRecords = true;
			const { queryClient, rerender } = renderView();
			openRow('abc', 0);
			const lookup = await seedLookup(queryClient);
			hold(queryClient, ['abc']);
			const reread = deferred();
			lookup.answer = () => reread.promise;
			act(() => editorProps.onReload!());

			rerender(viewOf(queryClient, 'cat'));
			openRow('abc', 0);
			await seedLookup(queryClient);
			reread.settle({ data: '<html>gateway</html>' });
			await settled();

			rerender(viewOf(queryClient, 'dog'));
			openRow('abc', 0);
			expect(editorProps.reloadUnconfirmed).toBe(true);
		});

		it('keeps the hold when a reread began before another unanswered request settled', async () => {
			permissionState.canInvalidateRecords = true;
			const { queryClient } = renderView();
			openRow('abc', 0);
			const lookup = await seedLookup(queryClient);
			hold(queryClient, ['abc']);
			const reread = deferred();
			lookup.answer = () => reread.promise;

			act(() => editorProps.onReload!());
			hold(queryClient, ['abc']);
			reread.settle(valid);
			await settled();

			expect(editorProps.reloadUnconfirmed).toBe(true);
		});

		it.each([
			['fails', (_queryClient: QueryClient) => Promise.reject(new Error('timeout'))],
			['is cancelled, keeping the copy from before', (queryClient: QueryClient) => {
				const never = new Promise<unknown>(() => {});
				setTimeout(() => void queryClient.cancelQueries({ queryKey: recordQueries.searchByIdKey }));
				return never;
			}],
			['answers with no record', (_queryClient: QueryClient) => Promise.resolve({ data: '<html>gateway</html>' })],
			['answers with no body', (_queryClient: QueryClient) => Promise.resolve({})],
		])('keeps the hold when the reread %s', async (_case, answer) => {
			permissionState.canInvalidateRecords = true;
			const { queryClient } = renderView();
			openRow('abc', 0);
			const lookup = await seedLookup(queryClient);
			hold(queryClient, ['abc']);
			lookup.answer = () => answer(queryClient);

			act(() => editorProps.onReload!());
			await settled();
			await settled();

			expect(editorProps.reloadUnconfirmed).toBe(true);
		});
	});

	it.each([['a page of HTML', '<html>gateway</html>'], ['a list with no record in it', [null]]])(
		'shows the clicked row read-only as a failed lookup, not a missing record, when it answers with %s',
		(_case, answer) => {
			recordQueries.searchById = { data: { data: answer }, isFetching: false, isError: false };
			renderView();

			act(() => tableViewRowClick.current!({ index: 0, original: { id: 'abc' } }));

			expect(editorProps.recordReadError).toBe("Harper's answer wasn't a list of records.");
			expect(editorProps.recordUnavailable).toBe(false);
			expect(editorProps.data).toEqual([{ id: 'abc' }]);
		},
	);

	it('refuses a confirmed cache action on selected rows once the role loses it', () => {
		permissionState.canInvalidateRecords = true;
		const refused = vi.spyOn(toast, 'error').mockImplementation(() => '');
		const { rerender } = renderView();
		selectRecords(['abc']);
		fireEvent.click(invalidateButton()!);

		permissionState.canInvalidateRecords = false;
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);
		answer('Invalidate');

		expect(refused).toHaveBeenCalledWith("You can't run cache actions on this table anymore", expect.anything());
		expect(invalidateRecords.mutate).not.toHaveBeenCalled();
	});

	it('matches a composite key being reloaded by value, not by array identity', () => {
		permissionState.canInvalidateRecords = true;
		invalidateRecords.pendingIds = [[['tenant', 7]]];
		renderView({ rows: [{ id: ['tenant', 7] }] });

		act(() => tableViewRowClick.current!({ index: 0, original: { id: ['tenant', 7] } }));

		expect(editorProps.reloadPending).toBe(true);
	});

	it('offers neither action, nor a selection for them, on a Harper that predates the operation', () => {
		permissionState.canDeleteRecords = false;
		permissionState.canInvalidateRecords = true;
		registrationVersion.current = '5.4.2';
		renderView();
		expect(tableViewSelection.current).toBeUndefined();
	});

	it('offers both on a Harper that has the operation', () => {
		permissionState.canDeleteRecords = false;
		permissionState.canInvalidateRecords = true;
		registrationVersion.current = '5.5.0';
		renderView();
		selectRecords(['abc']);
		expect(invalidateButton()).not.toBeNull();
	});
});

describe('DatabaseTableView selection scope', () => {
	const deleteSelectedButton = () => screen.queryByRole('button', { name: /Delete Selected/ });

	it('arms the delete with every key the grid reports as selectable', () => {
		renderView();

		// Select-all hands the grid's page keys straight through, so the delete is aimed at the same
		// rows the header checkbox claimed to tick.
		act(() => tableViewSelection.current!.toggleAll([1, 2, 3], true));
		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (3)');

		fireEvent.click(deleteSelectedButton()!);
		answer('Delete');

		expect(deleteRecords.mutate.mock.calls[0][0]).toMatchObject({ hashValues: [1, 2, 3] });

		act(() => tableViewSelection.current!.toggleAll([1, 2, 3], false));
		expect(deleteSelectedButton()).toBeNull();
	});

	it('drops the selection when the grid is refreshed', () => {
		// A refetch is the one moment the rows behind the checked keys can change without any query
		// parameter moving, so a selection that survived it would describe rows nobody has looked at.
		renderView();
		act(() => tableViewSelection.current!.toggleRow('abc'));
		expect(deleteSelectedButton()).not.toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Refresh table' }));

		expect(deleteSelectedButton()).toBeNull();
	});

	it('drops the selection between dot-containing database and table names', () => {
		describeTableData.current = dogTable;
		pageRows.current = [{ id: 42 }];
		const { rerender } = render(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="a.b" tableName="c" />
			</QueryClientProvider>,
		);
		act(() => tableViewSelection.current!.toggleRow(42));
		expect(deleteSelectedButton()).not.toBeNull();

		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="a" tableName="b.c" />
			</QueryClientProvider>,
		);

		expect(deleteSelectedButton()).toBeNull();
	});

	it('uses one visible-result identity across instance and cache-mode changes', () => {
		const { rerender } = renderView();
		const initialResultSet = tableViewResultSet.current;
		act(() => tableViewSelection.current!.toggleRow('abc'));
		expect(deleteSelectedButton()).not.toBeNull();

		instanceClientState.entityId = 'instance-2';
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);
		const nextInstanceResultSet = tableViewResultSet.current;
		expect(nextInstanceResultSet).not.toBe(initialResultSet);
		expect(deleteSelectedButton()).toBeNull();

		act(() => tableViewSelection.current!.toggleRow('abc'));
		expect(deleteSelectedButton()).not.toBeNull();

		openTableOptions();
		fireEvent.click(screen.getByRole('menuitem', { name: /Only If Cached/i }));
		expect(tableViewResultSet.current).not.toBe(nextInstanceResultSet);
		expect(deleteSelectedButton()).toBeNull();
	});

	it('reports a delete the server only partly applied instead of claiming success', () => {
		// `delete` answers 200 while naming the records it couldn't address. Reporting that as a clean
		// success is what #1643 was about on the update path.
		const warned = vi.spyOn(toast, 'error').mockImplementation(() => '');
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		renderView();
		act(() => tableViewSelection.current!.toggleAll(['a', 'b'], true));

		fireEvent.click(deleteSelectedButton()!);
		answer('Delete');
		act(() => deleteRecords.mutate.mock.calls[0][1].onSuccess({ deleted_hashes: ['a'], skipped_hashes: ['b'] }));

		expect(succeeded).not.toHaveBeenCalled();
		expect(warned.mock.calls[0][1]).toMatchObject({ description: expect.stringContaining('deleted 1 of 2') });
	});

	it('leaves the selection on another table alone when a delete settles after the switch', () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { rerender } = renderView();
		act(() => tableViewSelection.current!.toggleRow('abc'));
		fireEvent.click(deleteSelectedButton()!);
		answer('Delete');
		const [, handlers] = deleteRecords.mutate.mock.calls[0];

		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="cat" />
			</QueryClientProvider>,
		);
		act(() => tableViewSelection.current!.toggleRow('def'));
		act(() => handlers.onSuccess({ deleted_hashes: ['abc'], skipped_hashes: [] }));

		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (1)');
	});

	it('treats an unreadable delete answer as unproven rather than successful', () => {
		const warned = vi.spyOn(toast, 'error').mockImplementation(() => '');
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		renderView();
		act(() => tableViewSelection.current!.toggleRow('a'));

		fireEvent.click(deleteSelectedButton()!);
		answer('Delete');
		// Present but not an array: that responder does answer `delete`, and its answer is unreadable.
		act(() => deleteRecords.mutate.mock.calls[0][1].onSuccess({ skipped_hashes: null }));

		expect(succeeded).not.toHaveBeenCalled();
		expect(warned).toHaveBeenCalled();
	});
});

describe('DatabaseTableView a delete whose outcome is unknown', () => {
	type Handlers = { onSuccess: (response: unknown) => void; onError: (error: unknown) => void };

	function deleteSelected(keys: unknown[]): [{ readBack?: ReadBack }, Handlers] {
		renderView();
		act(() => tableViewSelection.current!.toggleAll(keys, true));
		fireEvent.click(screen.getByRole('button', { name: /Delete Selected/ }));
		answer('Delete');
		return deleteRecords.mutate.mock.calls[0] as [{ readBack?: ReadBack }, Handlers];
	}

	it('reads the deleted keys back, briefly, and says how many are left', async () => {
		searchById.mockResolvedValueOnce({ data: [{ id: 'b' }] });
		const [{ readBack }] = deleteSelected(['a', 'b']);

		await expect(readBack?.read()).resolves.toEqual({
			kind: 'inconclusive',
			message: "Harper didn't confirm the delete, and 1 of 2 records are still stored.",
		});
		expect(searchById).toHaveBeenCalledWith(
			{},
			expect.objectContaining({ databaseName: 'data', tableName: 'dog', ids: ['a', 'b'] }),
			{ timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true },
		);
	});

	it('says so when the delete is known only from reading the records back', () => {
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		const [, handlers] = deleteSelected(['a', 'b']);

		act(() => handlers.onSuccess(CONFIRMED_BY_READ_BACK));

		expect(succeeded).toHaveBeenCalledWith('2 records deleted successfully', {
			description: describeConfirmedByReadBack(2),
		});
	});

	const tableKey = ['instance-1', 'data', 'dog'];
	const openRecordKey = searchByIdInvalidationKey('instance-1', 'data', 'dog');

	async function refreshedAfter(error: () => unknown | Promise<unknown>) {
		const [, handlers] = deleteSelected(['a']);
		const failure = await error();
		const invalidated = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
		act(() => handlers.onError(failure));
		return invalidated.mock.calls.map(([filters]) => filters?.queryKey);
	}

	it('refreshes the grid and the open record once a read-back finds the records changed', async () => {
		expect(await refreshedAfter(() => new ReadBackInconclusiveError('1 of 2 records are still stored.'))).toEqual([
			tableKey,
			openRecordKey,
		]);
	});

	it.each([
		['showed nothing landed', () => new WriteNotAppliedError("The record wasn't deleted", 'It is still stored.')],
		[
			'found the records unchanged',
			() => new ReadBackInconclusiveError('It may still land.', { storedUnchanged: true }),
		],
		['had nothing to read back by', () => new UnconfirmedWriteError("Harper's answer couldn't be read")],
	])('refreshes only the grid when a read-back %s', async (_case, error) => {
		expect(await refreshedAfter(error)).toEqual([tableKey]);
	});

	it('refreshes nothing when the read-back failed too, or the delete was refused', async () => {
		const readBackFailedToo = () =>
			settleByReadBack(
				() => Promise.reject(new UnconfirmedWriteError("Harper's answer couldn't be read")),
				{ read: () => Promise.reject(new Error('Network Error')), connectionGeneration: () => 1 },
				{ title: '', message: '' },
			).catch((caught: unknown) => caught);

		expect(await refreshedAfter(readBackFailedToo)).toEqual([]);
		cleanup();
		deleteRecords.mutate.mockReset();
		vi.restoreAllMocks();
		expect(await refreshedAfter(() => new Error('Harper refused the delete'))).toEqual([]);
	});
});

describe('DatabaseTableView an edit whose outcome is unknown', () => {
	type Handlers = { onSuccess: (response: unknown) => void; onError: (error: unknown) => void };

	function save(records: Record<string, unknown>[]): [{ readBack?: ReadBack }, Handlers] {
		renderView();
		act(() => editorProps.onSaveChanges!(records));
		return updateRecords.mutate.mock.calls[0] as [{ readBack?: ReadBack }, Handlers];
	}

	it('reads the edited record back and judges it as a merge', async () => {
		searchById.mockResolvedValueOnce({ data: [{ id: 'abc', name: 'Rex', breed: 'pug', __updatedtime__: 2 }] });
		const [{ readBack }] = save([{ id: 'abc', name: 'Rex' }]);

		await expect(readBack?.read()).resolves.toEqual({ kind: 'applied' });
		expect(searchById).toHaveBeenCalledWith(
			{},
			expect.objectContaining({ databaseName: 'data', tableName: 'dog', ids: ['abc'] }),
			{ timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true },
		);
	});

	it("doesn't read back a key search_by_id can't take", () => {
		expect(save([{ id: 9007199254740993n, name: 'Rex' }])[0].readBack).toBeUndefined();
	});

	it('says so when the save is known only from reading the record back', () => {
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		const [, handlers] = save([{ id: 'abc', name: 'Rex' }]);

		act(() => handlers.onSuccess(CONFIRMED_BY_READ_BACK));

		expect(succeeded).toHaveBeenCalledWith('Record updated successfully', {
			description: describeConfirmedByReadBack(1),
		});
	});

	it('leaves the open record alone when the save did not land, so the draft survives', () => {
		const [, handlers] = save([{ id: 'abc', name: 'Rex' }]);
		const invalidated = vi.spyOn(QueryClient.prototype, 'invalidateQueries');

		act(() =>
			handlers.onError(new WriteNotAppliedError("The record wasn't updated", 'Your edit is still in the editor.'))
		);

		expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([['instance-1', 'data', 'dog']]);
	});
});

describe('DatabaseTableView selection follows the rows on screen', () => {
	const deleteSelectedButton = () => screen.queryByRole('button', { name: /Delete Selected/ });

	it('disarms a selected row that leaves the page without any query parameter changing', () => {
		// Adding a record invalidates this same list query, and React Query refetches on window focus
		// (no `defaultOptions` are registered, so that default is live). Either can swap the rows while
		// the epoch — entity, page, sort, filters, cache mode — is unchanged, so neither the epoch
		// reset nor `refreshTable` fires. Without deriving the selection from the rows actually shown,
		// "Delete Selected" stays armed for a record the user can no longer see.
		const { rerender } = renderView({ rows: [{ id: 'abc' }, { id: 'def' }] });
		act(() => tableViewSelection.current!.toggleRow('abc'));
		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (1)');

		pageRows.current = [{ id: 'def' }, { id: 'ghi' }];
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);

		expect(deleteSelectedButton()).toBeNull();
	});

	it('deletes only the keys still on the page', () => {
		const { rerender } = renderView({ rows: [{ id: 'abc' }, { id: 'def' }] });
		act(() => tableViewSelection.current!.toggleAll(['abc', 'def'], true));
		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (2)');

		pageRows.current = [{ id: 'def' }];
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);
		expect(deleteSelectedButton()!.textContent).toContain('Delete Selected (1)');

		fireEvent.click(deleteSelectedButton()!);
		answer('Delete');

		// 'abc' is still in the stored set, but it is no longer a row anyone can see.
		expect(deleteRecords.mutate.mock.calls[0][0]).toMatchObject({ hashValues: ['def'] });
	});

	it('keeps a record whose lookup failed read-only while the lookup is retried', () => {
		renderView({ rows: [{ id: 'abc', name: 'old' }] });
		recordQueries.searchById = { data: { data: [{ id: 'abc', name: 'old' }] }, isFetching: false, isError: true };
		act(() => tableViewRowClick.current!({ index: 0, original: { id: 'abc', name: 'old' } }));
		expect(editorProps.recordReadError).toBeDefined();

		recordQueries.searchById = { ...recordQueries.searchById, isFetching: true };
		act(() => tableViewRowClick.current!({ index: 0, original: { id: 'abc', name: 'old' } }));

		expect(editorProps.recordReadError).toBeDefined();
		expect(editorProps.recordUnavailable).toBe(false);
	});

	it('opens a row whose integer key was rounded read-only, without looking it up', () => {
		// 9007199254740993 parses to 9007199254740992, which a lookup would load in its place.
		const rounded = JSON.parse('9007199254740993');
		renderView({ rows: [{ id: rounded }] });

		act(() => tableViewRowClick.current!({ index: 0, original: { id: rounded } }));

		expect(editorProps.keyTooLarge).toBe(true);
		expect(recordQueries.searchByIdEnabled.at(-1)).toBe(false);
	});

	it('treats a composite key with a rounded part the same way', () => {
		const rounded = JSON.parse('["tenant",9007199254740993]');
		renderView({ rows: [{ id: rounded }] });

		act(() => tableViewRowClick.current!({ index: 0, original: { id: rounded } }));

		expect(editorProps.keyTooLarge).toBe(true);
		expect(recordQueries.searchByIdEnabled.at(-1)).toBe(false);
	});

	it('will not arm a delete for a row that only inherits its primary key', () => {
		// A primary key named `constructor` on a row that doesn't carry it resolves to the inherited
		// function unless the lookup is own-property guarded.
		describeTableData.current = {
			attributes: [{ attribute: 'constructor', type: 'string', is_primary_key: true, indexed: true }],
			primary_key: 'constructor',
		} as unknown as InstanceTable;
		pageRows.current = [{ other: 'inherits-only' }];
		render(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);

		act(() => tableViewSelection.current!.toggleRow(Object.prototype.constructor));

		expect(deleteSelectedButton()).toBeNull();
	});
});

describe('DatabaseTableView row editor write exclusions', () => {
	// An untyped array a legacy attribute registry kept, beside a table it happens to be named after.
	const albums = {
		attributes: [
			{ attribute: 'id', type: 'ID', is_primary_key: true },
			{ attribute: 'tracks', type: 'array' },
		],
		primary_key: 'id',
	} as unknown as InstanceTable;
	const albumTables = { data: { albums, Tracks: dogTable } } as unknown as InstanceDatabaseMap;

	function renderAlbums() {
		describeTableData.current = albums;
		pageRows.current = [];
		render(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="albums" instanceDatabaseMap={albumTables} />
			</QueryClientProvider>,
		);
	}

	it('lets the editor write an untyped array the schema does not declare', () => {
		renderAlbums();
		expect(editorProps.syntheticAttributes).toEqual([]);
	});

	it('keeps it out of writes once the schema declares it a relationship', () => {
		schemaRelationshipMap.current = {
			data: { albums: [{ attribute: 'tracks', relatedTableName: 'Tracks', isToMany: true, to: 'albumId' }] },
		};
		renderAlbums();
		expect(editorProps.syntheticAttributes).toEqual(['tracks']);
	});
});

describe('DatabaseTableView asking before an action', () => {
	it('cleans up orphan blobs only after the user agrees, once', () => {
		staffState.isInstanceOperator = true;
		routerState.params = { instanceId: 'instance-1' };
		renderView();

		openTableOptions();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Cleanup Orphan Blobs' }));
		expect(question('Clean up orphan blobs?')).not.toBeNull();
		answer('Cancel');
		expect(cleanupOrphanBlobs.mutate).not.toHaveBeenCalled();
		// Opened from a menu: closing it must not leave the page unclickable.
		expect(document.body.style.pointerEvents).not.toBe('none');

		openTableOptions();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Cleanup Orphan Blobs' }));
		answer('Clean Up');

		expect(cleanupOrphanBlobs.mutate).toHaveBeenCalledTimes(1);
		expect(cleanupOrphanBlobs.mutate.mock.calls[0][0]).toMatchObject({ databaseName: 'data' });
		expect(document.body.style.pointerEvents).not.toBe('none');
	});

	it('does not ask again while a cleanup is already running', () => {
		staffState.isInstanceOperator = true;
		routerState.params = { instanceId: 'instance-1' };
		cleanupOrphanBlobs.isPending = true;
		renderView();

		openTableOptions();
		const cleanup = screen.getByRole('menuitem', { name: 'Cleanup Orphan Blobs' });
		expect(cleanup.getAttribute('aria-disabled')).toBe('true');
		fireEvent.click(cleanup);
		fireEvent.keyDown(cleanup, { key: 'Enter' });

		expect(question('Clean up orphan blobs?')).toBeNull();
		expect(cleanupOrphanBlobs.mutate).not.toHaveBeenCalled();
	});

	// The view stays mounted when the route moves to another table, so a question asked about one
	// must not be answerable once the view shows the other.
	it('drops a question once the view is showing another table, and does not bring it back', () => {
		staffState.isInstanceOperator = true;
		routerState.params = { instanceId: 'instance-1' };
		const { rerender } = renderView();
		const show = (databaseName: string, tableName: string) =>
			rerender(
				<QueryClientProvider client={new QueryClient()}>
					<DatabaseTableView databaseName={databaseName} tableName={tableName} />
				</QueryClientProvider>,
			);
		const ask = () => {
			openTableOptions();
			fireEvent.click(screen.getByRole('menuitem', { name: 'Cleanup Orphan Blobs' }));
			expect(question('Clean up orphan blobs?')).not.toBeNull();
		};

		ask();
		show('data', 'cat');
		expect(question('Clean up orphan blobs?')).toBeNull();
		show('data', 'dog');
		expect(question('Clean up orphan blobs?')).toBeNull();

		ask();
		show('other', 'dog');
		expect(question('Clean up orphan blobs?')).toBeNull();
		show('data', 'dog');

		ask();
		instanceClientState.entityId = 'instance-2';
		show('data', 'dog');
		expect(question('Clean up orphan blobs?')).toBeNull();
		expect(cleanupOrphanBlobs.mutate).not.toHaveBeenCalled();
	});

	it('drops the delete question once its rows leave the screen', () => {
		const { rerender } = renderView({ rows: [{ id: 'abc' }, { id: 'def' }] });
		act(() => tableViewSelection.current!.toggleRow('abc'));
		fireEvent.click(screen.getByRole('button', { name: /Delete Selected/ }));
		expect(question('Delete 1 record from "dog"?')).not.toBeNull();

		// A focus refetch, or another writer's record, moving the row onto the next page.
		pageRows.current = [{ id: 'def' }, { id: 'ghi' }];
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<DatabaseTableView databaseName="data" tableName="dog" />
			</QueryClientProvider>,
		);

		expect(question(/^Delete/)).toBeNull();
		expect(deleteRecords.mutate).not.toHaveBeenCalled();
	});

	it('skips reading component schemas for relationships when the session cannot read component files', () => {
		permissionState.componentFileAccess = false;
		renderView();

		expect(recordQueries.schemaDiscoveryEnabled.length).toBeGreaterThan(0);
		expect(recordQueries.schemaDiscoveryEnabled.every((enabled) => enabled === false)).toBe(true);
	});

	it('sends no record query for a table the session cannot read, and says why instead of showing it empty', () => {
		permissionState.readDenied = true;
		describeTableData.current = dogTable;
		pageRows.current = [{ id: 42 }];
		renderView();

		expect(recordQueries.enabled.length).toBeGreaterThan(0);
		expect(recordQueries.enabled.every((enabled) => enabled === false)).toBe(true);
		expect(tableViewData.current).toEqual([]);
		expect(screen.getByText('This connection can describe the table but not read its records.')).toBeTruthy();
		openTableOptions();
		expect(exportCsvItem()?.getAttribute('aria-disabled')).toBe('true');
	});
});
