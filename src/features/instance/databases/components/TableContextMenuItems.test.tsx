/**
 * @vitest-environment jsdom
 */
import { ContextMenu, ContextMenuContent } from '@/components/ui/contextMenu';
import { TableContextMenuItems } from '@/features/instance/databases/components/TableContextMenuItems';
import { LocalRolePermission } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The permission hooks read the signed-in role from the auth store and the ids from the router; both
// are mocked so the real allowlist -> hook -> rendered control path is what the assertions exercise.
const permission = vi.hoisted(() => ({ current: undefined as LocalRolePermission | undefined }));
const exportTableSpy = vi.hoisted(() => vi.fn());
const schemaFileLinks = vi.hoisted(() => ({
	files: [] as { project: string; file: string }[],
	label: 'Edit Schema',
	applicationsPath: '/instance-1',
}));

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ instanceId: 'instance-1' }),
	Link: ({ to, search, ...props }: React.ComponentProps<'a'> & { to: string; search?: { open?: string } }) => (
		<a {...props} href={`${to}?open=${search?.open ?? ''}`} />
	),
}));

vi.mock('@/features/instance/databases/hooks/useSchemaFileLinks', () => ({
	useSchemaFileLinks: () => schemaFileLinks,
}));

vi.mock('@/hooks/useAuth', () => ({
	useInstanceAuth: () => ({ user: { role: { permission: permission.current } } }),
	isAdminMode: () => false,
	useCloudAuth: () => ({ user: null }),
}));

// Which versions check the list first is covered in usePermissions.browseManage.test.tsx.
vi.mock('@/hooks/useAllowlistGatesStructureUser', () => ({ useAllowlistGatesStructureUser: () => true }));

vi.mock('@/features/instance/databases/hooks/useExportTable', () => ({
	useExportTable: () => ({ exportTable: exportTableSpy }),
}));

const keyedTable = { primary_key: 'id', attributes: [{ attribute: 'id', is_primary_key: true }] };

function renderMenu(rolePermission: Record<string, unknown>, dog: Record<string, unknown> = keyedTable) {
	return renderMenuOver(rolePermission, { data: { dog, cat: keyedTable } });
}

function renderMenuOver(rolePermission: Record<string, unknown>, instanceDatabaseMap: unknown, tableName = 'dog') {
	permission.current = rolePermission as unknown as LocalRolePermission;
	const menu = (map: unknown) => (
		<ContextMenu open>
			<ContextMenuContent forceMount>
				<TableContextMenuItems databaseName="data" tableName={tableName} instanceDatabaseMap={map as never} />
			</ContextMenuContent>
		</ContextMenu>
	);
	const view = render(menu(instanceDatabaseMap));
	return { ...view, rerenderOver: (map: unknown) => view.rerender(menu(map)) };
}

const addRecords = () => screen.queryByText('Add New Record(s)');
const importData = () => screen.queryByText('Import Data');
const dropTable = () => screen.queryByRole('menuitem', { name: 'Drop Table' });
const exportCsv = () => screen.getByRole('menuitem', { name: 'Export CSV' });
const exportJson = () => screen.getByRole('menuitem', { name: 'Export JSON' });

afterEach(() => {
	cleanup();
	permission.current = undefined;
	exportTableSpy.mockClear();
	schemaFileLinks.files = [];
});

describe('TableContextMenuItems allowlist gating', () => {
	it('offers both write entries to an unrestricted super_user', () => {
		renderMenu({ super_user: true });
		expect(addRecords()).not.toBeNull();
		expect(importData()).not.toBeNull();
	});

	it('hides both from a role the allowlist limits to reads', () => {
		renderMenu({ operations: ['read_only'], data: { tables: { dog: tableGrant() } } });
		expect(addRecords()).toBeNull();
		expect(importData()).toBeNull();
	});

	// The two entries issue different operations, so a CSV grant keeps Import Data while Add Records --
	// which sends `insert` -- goes away.
	it('keeps Import Data but drops Add Records for a bulk-load grant', () => {
		renderMenu({ operations: ['csv_url_load', 'get_job'], data: { tables: { dog: tableGrant() } } });
		expect(addRecords()).toBeNull();
		expect(importData()).not.toBeNull();
	});

	it('hides Import Data when a CSV load has no get_job to poll with', () => {
		renderMenu({ operations: ['csv_url_load'], data: { tables: { dog: tableGrant() } } });
		expect(importData()).toBeNull();
	});

	it('offers both when the allowlist names insert', () => {
		renderMenu({ operations: ['insert'], data: { tables: { dog: tableGrant() } } });
		expect(addRecords()).not.toBeNull();
		expect(importData()).not.toBeNull();
	});

	it.each([
		['offers Drop Table to a structure user whose list names it', ['drop_table'], true],
		['hides Drop Table from one whose list names only the other structure operations', [
			'create_table',
			'drop_database',
		], false],
	])('%s', (_what, operations, offered) => {
		renderMenu({ super_user: false, structure_user: true, operations });
		expect(dropTable() !== null).toBe(offered);
	});

	it('offers neither while the permission is still loading', () => {
		renderMenu(undefined as never);
		expect(addRecords()).toBeNull();
		expect(importData()).toBeNull();
	});
});

describe('TableContextMenuItems on a table with no primary key', () => {
	it('withdraws Add and Import and disables Export, even for a super_user', () => {
		renderMenu({ super_user: true }, { attributes: [] });
		expect(addRecords()).toBeNull();
		expect(importData()).toBeNull();
		expect(exportCsv().hasAttribute('data-disabled')).toBe(true);
		expect(exportJson().hasAttribute('data-disabled')).toBe(true);
	});

	it('leaves Export enabled on a keyed table', () => {
		renderMenu({ super_user: true });
		expect(exportCsv().hasAttribute('data-disabled')).toBe(false);
	});

	it('disables Export on a keyed table the role cannot read, and sends nothing', () => {
		renderMenu({ super_user: false, operations: ['describe_all', 'describe_table'] });
		expect(exportCsv().hasAttribute('data-disabled')).toBe(true);
		expect(exportJson().hasAttribute('data-disabled')).toBe(true);
		fireEvent.click(exportCsv());
		fireEvent.click(exportJson());
		expect(exportTableSpy).not.toHaveBeenCalled();
	});
});

describe('TableContextMenuItems on a table the map does not describe', () => {
	// Two other tables, so the database's last table is not what withholds Drop Table.
	const otherTables = { cat: keyedTable, cow: keyedTable };

	function expectNothingOffered() {
		expect(addRecords()).toBeNull();
		expect(importData()).toBeNull();
		expect(dropTable()).toBeNull();
		expect(exportCsv().hasAttribute('data-disabled')).toBe(true);
		expect(exportJson().hasAttribute('data-disabled')).toBe(true);
		fireEvent.click(exportCsv());
		fireEvent.click(exportJson());
		expect(exportTableSpy).not.toHaveBeenCalled();
	}

	it('offers nothing that needs its key while the map is missing', () => {
		renderMenuOver({ super_user: true }, undefined);
		expectNothingOffered();
	});

	it('offers nothing that needs its key when the map lacks the table', () => {
		renderMenuOver({ super_user: true }, { data: otherTables });
		expectNothingOffered();
	});

	it('reads only the map’s own tables, whatever the table is called', () => {
		renderMenuOver({ super_user: true }, { data: otherTables }, 'constructor');
		expectNothingOffered();
	});

	// Both menus list tables from the map, so an open one meets an undescribed table when a refetch
	// lands without it: another tab or user dropped it.
	it('withdraws them from an open menu once a refetched map drops the table', () => {
		const { rerenderOver } = renderMenuOver({ super_user: true }, { data: { dog: keyedTable, ...otherTables } });
		expect(exportCsv().hasAttribute('data-disabled')).toBe(false);
		expect(dropTable()).not.toBeNull();

		rerenderOver({ data: otherTables });
		expectNothingOffered();
	});
});

describe('TableContextMenuItems Export', () => {
	// The export names a table's computed attributes from its describe, which the browse page's
	// describe_all carries; without it the exported file leaves their values out (#1820).
	it('hands the export the table and its database from the map', () => {
		renderMenu({ super_user: true });
		fireEvent.click(exportCsv());
		expect(exportTableSpy).toHaveBeenCalledWith(expect.objectContaining({
			format: 'csv',
			primaryKey: 'id',
			instanceTable: keyedTable,
			databaseTables: { dog: keyedTable, cat: keyedTable },
		}));
	});

	it('offers JSON beside CSV, under the same gate', () => {
		renderMenu({ super_user: true });
		expect(exportJson().hasAttribute('data-disabled')).toBe(false);
		fireEvent.click(exportJson());
		expect(exportTableSpy).toHaveBeenLastCalledWith(expect.objectContaining({ format: 'json', primaryKey: 'id' }));
	});
});

function tableGrant() {
	return { read: true, insert: true, update: false, delete: false, attribute_permissions: null };
}

describe('TableContextMenuItems schema link', () => {
	it('opens the file that declares the table, as the table view’s menu does', () => {
		schemaFileLinks.files = [{ project: 'library', file: 'schemas/schema.graphql' }];
		renderMenu({ super_user: true });
		const link = screen.getByRole('menuitem', { name: 'Edit Schema' });
		expect(link.getAttribute('href')).toBe('/instance-1?open=library/schemas/schema.graphql');
	});

	it('offers none for a table no schema file declares', () => {
		renderMenu({ super_user: true });
		expect(screen.queryByRole('menuitem', { name: /Schema/ })).toBeNull();
	});
});
