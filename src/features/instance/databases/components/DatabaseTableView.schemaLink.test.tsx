/**
 * @vitest-environment jsdom
 */
import { InstanceDatabaseMap, InstanceTable } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseTableView } from './DatabaseTableView';

vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useStudioConfiguration: () => ({
		configuration: { navigation: { applications: navigation.applications } },
		isPending: navigation.pending,
	}),
}));
vi.mock('@tanstack/react-router', () => {
	const params = { organizationId: 'org-1', clusterId: 'cluster-1' };
	const search = {};
	return {
		useParams: () => params,
		useSearch: () => search,
		// Spreads the rest, as the real Link does, so a menu item's role and handlers reach the anchor.
		Link: ({ to, search, ...props }: React.ComponentProps<'a'> & { to: string; search?: { open?: string } }) => (
			<a {...props} href={`${to}?open=${search?.open ?? ''}`} />
		),
	};
});

const navigation = vi.hoisted(() => ({ applications: 'visible', pending: false }));
const parsed = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/features/instance/applications/lib/schema/parseSchema', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/instance/applications/lib/schema/parseSchema')>();
	return {
		...actual,
		parseSchema: (source: string) => {
			parsed.count++;
			return actual.parseSchema(source);
		},
	};
});

const instance = vi.hoisted(() => ({
	componentCalls: 0,
	files: {} as Record<string, string>,
	canWriteComponentFiles: true,
}));

function table(name: string): InstanceTable {
	return {
		schema: 'data',
		name,
		hash_attribute: 'id',
		audit: true,
		schema_defined: true,
		attributes: [{ attribute: 'id', type: 'ID', is_primary_key: true }],
		db_size: 65536,
		sources: [],
		record_count: 1,
		table_size: 4096,
		db_audit_size: 4096,
	};
}

const databaseMap: InstanceDatabaseMap = { data: { Book: table('Book'), Loose: table('Loose') } };

vi.mock('@/config/useInstanceClient', () => {
	const instanceClient = {
		post: async (_url: string, body: { operation: string; table?: string; project?: string; file?: string }) => {
			switch (body.operation) {
				case 'describe_table':
					return { data: databaseMap.data[body.table!], status: 200 };
				case 'registration_info':
					return { data: { version: '5.3.0' }, status: 200 };
				case 'get_components':
					instance.componentCalls++;
					return {
						data: {
							name: 'components',
							entries: Object.keys(instance.files).map((project) => ({
								name: project,
								entries: [{ name: 'schemas', entries: [{ name: 'schema.graphql' }] }],
							})),
						},
						status: 200,
					};
				case 'get_component_file':
					return { data: { message: instance.files[body.project!] }, status: 200 };
				case 'search_by_value':
					return { data: [{ id: 'b1' }], status: 200 };
				default:
					return { data: [], status: 200 };
			}
		},
	};
	const params = { entityId: 'instance-1', instanceClient, entityType: 'instance' };
	return { useInstanceClientIdParams: () => params };
});

vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: () => false }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: () => true,
	useInstanceOperationAccess: (operation: string) =>
		operation === 'set_component_file' ? instance.canWriteComponentFiles : true,
}));
vi.mock('@/hooks/usePermissions', () => ({
	useInstanceSchemaTableReadDenied: () => false,
	useInstanceBrowseManagePermission: () => true,
	useInstanceImportDataPermission: () => true,
	useInstanceImportCapabilities: () => ({
		methods: { sample: true, file: true, url: true },
		allowsSource: () => true,
		allowsDestination: () => true,
	}),
	useInstanceSchemaTablePermission: () => true,
	useInstanceTablePutPermission: () => true,
	useInstanceTableInvalidatePermission: () => false,
}));
vi.mock('./PickColumnsDropdown', () => ({ PickColumnsDropdown: () => null }));
vi.mock('../modals/EditTableRowModal', () => ({ EditTableRowModal: () => null }));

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
	instance.componentCalls = 0;
	instance.files = {};
	instance.canWriteComponentFiles = true;
	navigation.applications = 'visible';
	navigation.pending = false;
	parsed.count = 0;
});

async function openTableOptions(tableName: string, { linked = true } = {}) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={queryClient}>
			<DatabaseTableView instanceDatabaseMap={databaseMap} databaseName="data" tableName={tableName} />
		</QueryClientProvider>,
	);
	await screen.findByRole('cell', { name: 'b1' }, { timeout: 10_000 });
	await vi.waitFor(() =>
		expect(queryClient.getQueryState(['instance-1', 'schema-relationships'])?.status).toBe('success')
	);
	if (linked) {
		await vi.waitFor(() =>
			expect(queryClient.getQueryState(['instance-1', 'schema-table-files'])?.status).toBe('success')
		);
	} else {
		expect(queryClient.getQueryState(['instance-1', 'schema-table-files'])?.status).not.toBe('success');
	}
	expect(instance.componentCalls).toBe(1);
	fireEvent.pointerDown(screen.getByLabelText('Table options').closest('button')!, { button: 0, ctrlKey: false });
	await screen.findByRole('menuitem', { name: 'Export CSV' });
}

const schemaLinks = () => screen.queryAllByRole('menuitem').filter((item) => /Schema/.test(item.textContent ?? ''));

describe('DatabaseTableView link to the schema file that declares the table', { timeout: 30_000 }, () => {
	it('opens the declaring file in the cluster’s Applications editor', async () => {
		instance.files = { library: 'type Book @table { id: ID @primaryKey }' };
		await openTableOptions('Book');
		const [link] = schemaLinks();
		expect(link.textContent).toBe('Edit Schema');
		expect(link.getAttribute('href')).toBe('/org-1/cluster-1/apps?open=library/schemas/schema.graphql');
		expect(instance.componentCalls).toBe(1);
		expect(parsed.count).toBe(1);
	});

	it('offers nothing for a table no schema declares', async () => {
		instance.files = { library: 'type Book @table { id: ID @primaryKey }' };
		await openTableOptions('Loose');
		expect(schemaLinks()).toEqual([]);
	});

	it('says View Schema to a role that cannot write component files', async () => {
		instance.files = { library: 'type Book @table { id: ID @primaryKey }' };
		instance.canWriteComponentFiles = false;
		await openTableOptions('Book');
		expect(schemaLinks().map((item) => item.textContent)).toEqual(['View Schema']);
	});

	it('names each file when more than one component declares the table', async () => {
		instance.files = {
			library: 'type Book @table { id: ID @primaryKey }',
			shop: 'type Volume @table(table: "Book") { id: ID @primaryKey }',
		};
		await openTableOptions('Book');
		expect(schemaLinks().map((item) => item.getAttribute('href'))).toEqual([
			'/org-1/cluster-1/apps?open=library/schemas/schema.graphql',
			'/org-1/cluster-1/apps?open=shop/schemas/schema.graphql',
		]);
		expect(schemaLinks()[1].textContent).toBe('Edit Schema shop/schemas/schema.graphql');
	});

	it('offers nothing where the cluster hides Applications, whose index would drop the file', async () => {
		instance.files = { library: 'type Book @table { id: ID @primaryKey }' };
		navigation.applications = 'hidden';
		await openTableOptions('Book', { linked: false });
		expect(schemaLinks()).toEqual([]);
	});

	it('offers nothing until the cluster’s configuration says whether Applications is shown', async () => {
		instance.files = { library: 'type Book @table { id: ID @primaryKey }' };
		navigation.pending = true;
		await openTableOptions('Book', { linked: false });
		expect(schemaLinks()).toEqual([]);
	});
});
