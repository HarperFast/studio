import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/contextMenu';
import { SchemaFileLink } from '@/features/instance/databases/components/SchemaFileLink';
import {
	describedDatabase,
	describedTable,
	describedTableNames,
} from '@/features/instance/databases/functions/describedTable';
import { browsePrimaryKey } from '@/features/instance/databases/functions/formatBrowseDataTableHeader';
import { TableExportFormat, useExportTable } from '@/features/instance/databases/hooks/useExportTable';
import { useSchemaFileLinks } from '@/features/instance/databases/hooks/useSchemaFileLinks';
import {
	useInstanceBrowseManagePermission,
	useInstanceImportDataPermission,
	useInstanceSchemaTablePermission,
	useInstanceSchemaTableReadDenied,
} from '@/hooks/usePermissions';
import { InstanceDatabaseMap } from '@/integrations/api/api.patch';
import { setWatchedValue } from '@/lib/events/watcher';
import { useParams } from '@tanstack/react-router';
import { CloudDownloadIcon, CloudUploadIcon, PlusIcon, TrashIcon } from 'lucide-react';

/**
 * The per-table right-click actions (Add Records / Import / Export / Edit Schema / Drop Table), shared by the
 * sidebar tree and the database overview's table list so both menus stay identical. Fires the same
 * target-carrying watched values the toolbar uses; Export runs the shared export hook directly.
 * Renders only `ContextMenuItem`s, so it must live inside a `ContextMenuContent`.
 */
export function TableContextMenuItems({ databaseName, tableName, instanceDatabaseMap }: {
	databaseName: string;
	tableName: string;
	instanceDatabaseMap?: InstanceDatabaseMap;
}) {
	const { clusterId, instanceId }: { clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const canInsert = useInstanceSchemaTablePermission(instanceId ?? clusterId, databaseName, tableName, 'insert');
	const canImport = useInstanceImportDataPermission(instanceId ?? clusterId, databaseName, tableName);
	const readDenied = useInstanceSchemaTableReadDenied(instanceId ?? clusterId, databaseName, tableName);
	const { exportTable } = useExportTable();
	const schemaFileLinks = useSchemaFileLinks(databaseName, tableName);

	const databaseTables = describedDatabase(instanceDatabaseMap, databaseName);
	const isLastTable = describedTableNames(instanceDatabaseMap, databaseName).length <= 1;
	const instanceTable = describedTable(instanceDatabaseMap, databaseName, tableName);
	const canDropTable = useInstanceBrowseManagePermission(!!instanceTable && !isLastTable && 'drop_table');
	const primaryKey = browsePrimaryKey(instanceTable);
	// Same withdrawal as the table view's toolbar: rows added here couldn't be listed there.
	const hasKnownPrimaryKey = !!primaryKey;

	const onExport = (format: TableExportFormat) => {
		void exportTable({
			format,
			databaseName,
			tableName,
			primaryKey,
			conditions: null,
			instanceTable,
			databaseTables,
		});
	};

	return (
		<>
			{canInsert && hasKnownPrimaryKey && (
				<ContextMenuItem onSelect={() => setWatchedValue('ShowAddTableRecords', { databaseName, tableName })}>
					<PlusIcon />
					Add New Record(s)
				</ContextMenuItem>
			)}
			{canImport && hasKnownPrimaryKey && (
				<ContextMenuItem onSelect={() => setWatchedValue('ShowImportData', { databaseName, tableName })}>
					<CloudUploadIcon />
					Import Data
				</ContextMenuItem>
			)}
			<ContextMenuItem onSelect={() => onExport('csv')} disabled={!hasKnownPrimaryKey || readDenied}>
				<CloudDownloadIcon />
				Export CSV
			</ContextMenuItem>
			<ContextMenuItem onSelect={() => onExport('json')} disabled={!hasKnownPrimaryKey || readDenied}>
				<CloudDownloadIcon />
				Export JSON
			</ContextMenuItem>
			{schemaFileLinks.files.map((schemaFile) => (
				<ContextMenuItem key={`${schemaFile.project}/${schemaFile.file}`} asChild>
					<SchemaFileLink links={schemaFileLinks} schemaFile={schemaFile} />
				</ContextMenuItem>
			))}
			{canDropTable && (
				<>
					<ContextMenuSeparator />
					<ContextMenuItem
						variant="destructive"
						onSelect={() => setWatchedValue('ShowDeleteTable', { databaseName, tableName })}
					>
						<TrashIcon />
						Drop Table
					</ContextMenuItem>
				</>
			)}
		</>
	);
}
