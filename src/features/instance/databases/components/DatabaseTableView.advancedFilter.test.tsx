/**
 * @vitest-environment jsdom
 */
import { InstanceDatabaseMap, InstanceTable } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseTableView } from './DatabaseTableView';

const route = vi.hoisted(() => ({ search: {} as { filters?: Record<string, string> } }));

vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useStudioConfiguration: () => ({ configuration: { navigation: {} }, isPending: false }),
}));
vi.mock('@tanstack/react-router', () => {
	const params = {};
	return {
		useParams: () => params,
		useSearch: () => route.search,
		Link: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
	};
});

type Filter =
	| { search_attribute: string | string[]; search_type: string; search_value: unknown }
	| { operator: 'and' | 'or'; conditions: Filter[] };

interface SearchBody {
	operation: string;
	database?: string;
	table?: string;
	project?: string;
	file?: string;
	conditions?: Filter[];
	allowFullScan?: boolean;
}

type Row = Record<string, unknown>;

function valueAt(record: Row, path: string | string[]): unknown {
	if (!Array.isArray(path)) {
		return record[path];
	}
	const [relationship, property] = path;
	if (relationship !== 'brand' || path.length !== 2) {
		throw new Error(`unexpected join ${path.join('.')}`);
	}
	return brands.find((brand) => brand.id === record.brandId)?.[property as keyof typeof brands[number]];
}

function matches(record: Row, filter: Filter): boolean {
	if ('conditions' in filter) {
		return filter.operator === 'or'
			? filter.conditions.some((child) => matches(record, child))
			: filter.conditions.every((child) => matches(record, child));
	}
	const value = valueAt(record, filter.search_attribute);
	switch (filter.search_type) {
		case 'equals':
			return value === filter.search_value;
		case 'starts_with':
			return String(value).startsWith(String(filter.search_value));
		default:
			throw new Error(`unexpected ${filter.search_type}`);
	}
}

const instance = vi.hoisted(() => ({ searches: [] as SearchBody[] }));

const brands = [
	{ id: 'b1', name: 'Acme', country: 'NZ' },
	{ id: 'b2', name: 'Bolt', country: 'US' },
	{ id: 'b3', name: 'Crane', country: 'NZ' },
];

const records = [
	{ id: 't1', name: 'John', note: 'alpha note', brandId: 'b1' },
	{ id: 't2', name: 'Johanna', note: 'beta', brandId: 'b2' },
	{ id: 't3', name: 'Bohn', note: 'gamma alpha', brandId: 'b3' },
];

// Brand indexes `country` and Thing indexes `name`, the other way round, so a join judged by the
// wrong table's index gets the wrong scan answer.
const schemaGraphql = 'type Brand @table { id: ID @primaryKey name: String country: String @indexed }\n'
	+ 'type Thing @table { id: ID @primaryKey name: String @indexed note: String'
	+ ' embedding: [Float] @indexed(type: "HNSW") brandId: ID @indexed brand: Brand @relationship(from: "brandId") }';

function tableDescription(name: string, attributes: InstanceTable['attributes'], recordCount: number): InstanceTable {
	return {
		schema: 'data',
		name,
		hash_attribute: 'id',
		audit: true,
		schema_defined: true,
		attributes,
		db_size: 65536,
		sources: [],
		record_count: recordCount,
		table_size: 4096,
		db_audit_size: 4096,
	};
}

// As harperdb 4.7.40 answers for `schemaGraphql`. Its describe lists the relationship as an attribute
// typed by the related table (`pushAtt` in `dataLayer/schemaDescribe.js`), but only the component
// schema names the foreign key a join on the related key is sent as.
const databaseMap: InstanceDatabaseMap = {
	data: {
		Thing: tableDescription('Thing', [
			{ attribute: 'id', type: 'ID', is_primary_key: true },
			{ attribute: 'name', type: 'String', indexed: {} },
			{ attribute: 'note', type: 'String' },
			{ attribute: 'embedding', type: 'array', elements: 'Float', indexed: { type: 'HNSW' } },
			{ attribute: 'brandId', type: 'ID', indexed: {} },
			{
				attribute: 'brand',
				type: 'Brand',
				properties: [{ type: 'ID', name: 'id' }, { type: 'String', name: 'name' }, {
					type: 'String',
					name: 'country',
				}],
			},
		], records.length),
		Brand: tableDescription('Brand', [
			{ attribute: 'id', type: 'ID', is_primary_key: true },
			{ attribute: 'name', type: 'String' },
			{ attribute: 'country', type: 'String', indexed: {} },
		], brands.length),
	},
};

vi.mock('@/config/useInstanceClient', () => {
	const instanceClient = {
		post: async (_url: string, body: SearchBody) => {
			switch (body.operation) {
				case 'describe_table':
					if (body.database !== 'data' || !Object.hasOwn(databaseMap.data, body.table!)) {
						throw new Error(`Table '${body.database}.${body.table}' does not exist`);
					}
					return { data: databaseMap.data[body.table!], status: 200 };
				case 'registration_info':
					return { data: { version: '4.7.40' }, status: 200 };
				case 'get_components':
					return {
						data: { name: 'components', entries: [{ name: 'app', entries: [{ name: 'schema.graphql' }] }] },
						status: 200,
					};
				case 'get_component_file':
					if (body.project !== 'app' || body.file !== 'schema.graphql') {
						throw new Error(`Component file not found '${body.project}/${body.file}'`);
					}
					return { data: { message: schemaGraphql }, status: 200 };
				case 'search_by_value':
				case 'search_by_conditions':
					// Recorded before the check, so a search sent too early is counted wherever it went.
					if (body.operation === 'search_by_conditions') {
						instance.searches.push(body);
					}
					if (body.database !== 'data' || body.table !== 'Thing') {
						throw new Error(`only Thing's records are served, not ${body.database}.${body.table}`);
					}
					if (body.operation === 'search_by_value') {
						return { data: records, status: 200 };
					}
					return {
						data: records.filter((record) => body.conditions!.every((filter) => matches(record, filter))),
						status: 200,
					};
				default:
					return { data: [], status: 200 };
			}
		},
	};
	const params = { entityId: 'instance-1', instanceClient, entityType: 'instance' };
	return { useInstanceClientIdParams: () => params };
});

vi.mock('@/hooks/useAuth', () => ({
	useStaffPermission: () => false,
}));

vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: () => true,
	useInstanceOperationAccess: () => true,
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
	instance.searches = [];
	route.search = {};
});

const scanQuestion = () => screen.queryByRole('alertdialog', { name: /^Scan every record in/ });
const findScanQuestion = () => screen.findByRole('alertdialog', { name: /^Scan every record in/ });
const answer = (name: 'Scan anyway' | 'Cancel') => fireEvent.click(screen.getByRole('button', { name }));

// Without `describe_all`'s map, Thing comes from describe_table alone and its relationship can't be
// resolved, since that needs the related table.
function renderView({ withDatabaseMap = false } = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const ui = () => (
		<QueryClientProvider client={client}>
			<DatabaseTableView
				instanceDatabaseMap={withDatabaseMap ? databaseMap : undefined}
				databaseName="data"
				tableName="Thing"
			/>
		</QueryClientProvider>
	);
	const view = render(ui());
	return { rerender: () => view.rerender(ui()) };
}

// The real grid renders slowly under a loaded test run, well past the one-second default.
const findCell = (name: string) => screen.findByRole('cell', { name }, { timeout: 10_000 });
const filterInput = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
const jsonBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Conditions as JSON' });

// The button stays disabled until the component schema has loaded.
async function openAdvancedFilter() {
	const button = await screen.findByRole<HTMLButtonElement>('button', { name: /advanced filter/i });
	await vi.waitFor(() => expect(button.disabled).toBe(false));
	fireEvent.click(button);
	return screen.findByRole('dialog', { name: 'Filter Thing' });
}

// Radix Tabs switch on mouse down, as a user's click does.
function showJson() {
	fireEvent.mouseDown(screen.getByRole('tab', { name: 'JSON' }));
}

async function pick(trigger: HTMLElement, option: RegExp) {
	await act(async () => {
		fireEvent.click(trigger);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('option', { name: option }));
	});
}

async function applyJson(filters: unknown) {
	await openAdvancedFilter();
	showJson();
	fireEvent.change(jsonBox(), { target: { value: JSON.stringify(filters) } });
	fireEvent.click(screen.getByRole('button', { name: 'Apply Filter' }));
}

const nameOrNote = [{
	operator: 'or',
	conditions: [
		{ search_attribute: 'name', search_type: 'equals', search_value: 'John' },
		{ search_attribute: 'note', search_type: 'equals', search_value: 'beta' },
	],
}];

describe('DatabaseTableView advanced filter', { timeout: 30_000 }, () => {
	it('sends a nested group, then shows it in place of the column inputs', async () => {
		renderView();
		await findCell('t1');
		const filters = [{
			operator: 'or',
			conditions: [
				{ search_attribute: 'name', search_type: 'equals', search_value: 'Bohn' },
				{ search_attribute: 'name', search_type: 'starts_with', search_value: 'Johan' },
			],
		}];
		await applyJson(filters);

		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));
		expect(instance.searches[0].conditions).toEqual(filters);
		expect(scanQuestion()).toBeNull();
		await findCell('t3');
		await findCell('t2');
		expect(screen.queryByRole('cell', { name: 't1' })).toBeNull();
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.getByRole('button', { name: /filtered by/i }).textContent).toContain(
			'name equals Bohn or name starts with Johan',
		);
		expect(filterInput('name')).toBeNull();
	});

	it('sends an "any of" built from the field and comparison pickers', async () => {
		renderView();
		await findCell('t1');
		const dialog = await openAdvancedFilter();
		await pick(within(dialog).getByRole('combobox', { name: 'Match all or any' }), /^any$/);
		await pick(within(dialog).getByRole('combobox', { name: 'Field' }), /^name/);
		await pick(within(dialog).getByRole('combobox', { name: 'Comparison' }), /^starts with$/);
		fireEvent.change(within(dialog).getByRole('textbox', { name: 'Value' }), { target: { value: 'Boh' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Condition' }));
		const second = within(dialog).getByRole('group', { name: 'Condition' });
		await pick(within(second).getByRole('combobox', { name: 'Field' }), /^name/);
		fireEvent.change(within(second).getByRole('textbox', { name: 'Value' }), { target: { value: 'Johanna' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Filter' }));

		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));
		expect(instance.searches[0].conditions).toEqual([{
			operator: 'or',
			conditions: [
				{ search_attribute: 'name', search_type: 'starts_with', search_value: 'Boh' },
				{ search_attribute: 'name', search_type: 'equals', search_value: 'Johanna' },
			],
		}]);
		await findCell('t3');
		await findCell('t2');
		expect(screen.queryByRole('cell', { name: 't1' })).toBeNull();
	});

	it('sends joins picked in an "any of", asking to scan the related table', async () => {
		renderView({ withDatabaseMap: true });
		await findCell('t1');
		const dialog = await openAdvancedFilter();
		await pick(within(dialog).getByRole('combobox', { name: 'Match all or any' }), /^any$/);
		await pick(within(dialog).getByRole('combobox', { name: 'Field' }), /^brand\.name/);
		fireEvent.change(within(dialog).getByRole('textbox', { name: 'Value' }), { target: { value: 'Bolt' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Condition' }));
		const second = within(dialog).getByRole('group', { name: 'Condition' });
		await pick(within(second).getByRole('combobox', { name: 'Field' }), /^brand\.id/);
		fireEvent.change(within(second).getByRole('textbox', { name: 'Value' }), { target: { value: 'b3' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Filter' }));

		const question = await findScanQuestion();
		expect(question.textContent).toContain('Scan every record in "Brand"?');
		expect(question.textContent).toContain('this filter on "brand.name"');
		expect(instance.searches).toEqual([]);
		answer('Scan anyway');

		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));
		expect(instance.searches[0]).toMatchObject({
			database: 'data',
			table: 'Thing',
			conditions: [{
				operator: 'or',
				conditions: [
					{ search_attribute: ['brand', 'name'], search_type: 'equals', search_value: 'Bolt' },
					{ search_attribute: 'brandId', search_type: 'equals', search_value: 'b3' },
				],
			}],
			allowFullScan: true,
		});
		await findCell('t2');
		await findCell('t3');
		expect(screen.queryByRole('cell', { name: 't1' })).toBeNull();
	});

	it('sends a join from a nested group without asking when an index serves each branch', async () => {
		renderView({ withDatabaseMap: true });
		await findCell('t1');
		const dialog = await openAdvancedFilter();
		await pick(within(dialog).getByRole('combobox', { name: 'Field' }), /^note/);
		fireEvent.change(within(dialog).getByRole('textbox', { name: 'Value' }), { target: { value: 'beta' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Group' }));
		const group = within(dialog).getByRole('group', { name: 'Condition group' });
		await pick(within(group).getByRole('combobox', { name: 'Field' }), /^brand\.country/);
		fireEvent.change(within(group).getByRole('textbox', { name: 'Value' }), { target: { value: 'NZ' } });
		fireEvent.click(within(group).getByRole('button', { name: 'Condition' }));
		const second = within(group).getByRole('group', { name: 'Condition' });
		await pick(within(second).getByRole('combobox', { name: 'Field' }), /^name/);
		fireEvent.change(within(second).getByRole('textbox', { name: 'Value' }), { target: { value: 'Johanna' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Filter' }));

		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));
		expect(scanQuestion()).toBeNull();
		expect(instance.searches[0]).toMatchObject({ database: 'data', table: 'Thing' });
		expect(instance.searches[0].allowFullScan).toBeUndefined();
		expect(instance.searches[0].conditions).toEqual([
			{ search_attribute: 'note', search_type: 'equals', search_value: 'beta' },
			{
				operator: 'or',
				conditions: [
					{ search_attribute: ['brand', 'country'], search_type: 'equals', search_value: 'NZ' },
					{ search_attribute: 'name', search_type: 'equals', search_value: 'Johanna' },
				],
			},
		]);
		await findCell('t2');
		expect(screen.queryByRole('cell', { name: 't1' })).toBeNull();
		expect(screen.queryByRole('cell', { name: 't3' })).toBeNull();
	});

	it('asks before an "any of" with a branch no index can answer', async () => {
		renderView();
		await findCell('t1');
		await applyJson(nameOrNote);

		const question = await findScanQuestion();
		expect(question.textContent).toContain('this filter on "note"');
		expect(instance.searches).toEqual([]);
		answer('Scan anyway');

		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));
		expect(instance.searches[0]).toMatchObject({ conditions: nameOrNote, allowFullScan: true });
		await findCell('t2');
		expect(screen.getByRole('button', { name: /filtered by/i })).toBeTruthy();
		expect(screen.queryByRole('dialog', { name: 'Filter Thing' })).toBeNull();
	});

	it('returns to the dialog, filter intact, when the scan is declined', async () => {
		renderView();
		await findCell('t1');
		await applyJson(nameOrNote);

		const question = await findScanQuestion();
		fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));

		await vi.waitFor(() => expect(scanQuestion()).toBeNull());
		expect(screen.getByRole('dialog', { name: 'Filter Thing' })).toBeTruthy();
		expect(JSON.parse(jsonBox().value)).toEqual(nameOrNote);
		expect(instance.searches).toEqual([]);
		expect(screen.queryByRole('button', { name: /filtered by/i })).toBeNull();
	});

	it('keeps the dialog open, sending nothing, when the filter names a vector', async () => {
		renderView();
		await findCell('t1');
		const filters = [{ search_attribute: 'embedding', search_type: 'equals', search_value: 'x' }];
		await applyJson(filters);

		await vi.waitFor(() => expect(screen.getByRole('dialog', { name: 'Filter Thing' })).toBeTruthy());
		expect(JSON.parse(jsonBox().value)).toEqual(filters);
		expect(scanQuestion()).toBeNull();
		expect(instance.searches).toEqual([]);
	});

	it('offers a declined deep link in the column inputs in place of an advanced filter', async () => {
		const view = renderView();
		await findCell('t1');
		await applyJson([{ search_attribute: 'name', search_type: 'equals', search_value: 'Bohn' }]);
		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));

		route.search = { filters: { note: 'beta' } };
		view.rerender();
		await findScanQuestion();
		answer('Cancel');

		await vi.waitFor(() => expect(filterInput('note')?.value).toBe('beta'));
		expect(screen.queryByRole('button', { name: /filtered by/i })).toBeNull();
		expect(instance.searches).toHaveLength(1);
		fireEvent.click(screen.getByRole('button', { name: /apply filters/i }));
		await findScanQuestion();
		answer('Scan anyway');

		await vi.waitFor(() => expect(instance.searches).toHaveLength(2));
		expect(instance.searches[1].conditions).toEqual([
			{ search_attribute: 'note', search_type: 'equals', search_value: 'beta' },
		]);
	});

	it('keeps an advanced filter’s summary when a deep link names a vector', async () => {
		const view = renderView();
		await findCell('t1');
		await applyJson([{ search_attribute: 'name', search_type: 'equals', search_value: 'Bohn' }]);
		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));

		route.search = { filters: { embedding: 'x' } };
		view.rerender();

		await vi.waitFor(() => expect(screen.getByRole('button', { name: /filtered by/i })).toBeTruthy());
		expect(screen.queryByRole('button', { name: /apply filters/i })).toBeNull();
		expect(scanQuestion()).toBeNull();
		expect(instance.searches).toHaveLength(1);
	});

	it('starts from what the column inputs hold, and reopens on the applied filter', async () => {
		renderView();
		await findCell('t1');
		fireEvent.click(screen.getByRole('button', { name: /show filters/i }));
		fireEvent.change(filterInput('name')!, { target: { value: 'Jo*' } });

		await openAdvancedFilter();
		showJson();
		expect(JSON.parse(jsonBox().value)).toEqual([
			{ search_attribute: 'name', search_type: 'starts_with', search_value: 'Jo' },
		]);
		fireEvent.click(screen.getByRole('button', { name: 'Apply Filter' }));
		await vi.waitFor(() => expect(instance.searches).toHaveLength(1));

		await openAdvancedFilter();
		showJson();
		expect(JSON.parse(jsonBox().value)).toEqual(instance.searches[0].conditions);
	});

	it('keeps the dialog open and says why when the JSON isn’t a list of conditions', async () => {
		renderView();
		await findCell('t1');
		await applyJson({ name: 'John' });

		expect((await screen.findByRole('alert')).textContent).toMatch(/^Not a list of conditions/);
		expect(screen.getByRole('dialog', { name: 'Filter Thing' })).toBeTruthy();
		expect(instance.searches).toEqual([]);
	});

	it('clears the filter from the dialog', async () => {
		renderView();
		await findCell('t1');
		await applyJson([{ search_attribute: 'name', search_type: 'equals', search_value: 'Bohn' }]);
		await vi.waitFor(() => expect(screen.queryByRole('cell', { name: 't1' })).toBeNull());

		await openAdvancedFilter();
		fireEvent.click(screen.getByRole('button', { name: 'Clear Filter' }));

		await findCell('t1');
		expect(screen.queryByRole('button', { name: /filtered by/i })).toBeNull();
		expect(screen.getByRole('button', { name: /^advanced filter$/i })).toBeTruthy();
	});
});
