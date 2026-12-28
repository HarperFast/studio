/**
 * @vitest-environment jsdom
 */
import { InstanceTable } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseTableView } from './DatabaseTableView';

const route = vi.hoisted(() => ({ search: {} as { filters?: Record<string, string> } }));
const selection = vi.hoisted(() => ({ allowed: true, asked: [] as unknown[] }));

vi.mock('@tanstack/react-router', () => {
	const params = {};
	return {
		useParams: () => params,
		useSearch: () => route.search,
		Link: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
	};
});

type Filter = { search_attribute: string; search_value: unknown } | { operator: 'and' | 'or'; conditions: Filter[] };

interface Body {
	operation: string;
	conditions?: Filter[];
	[key: string]: unknown;
}

// Equality only, which is all these tests filter on.
function matches(record: Record<string, unknown>, filter: Filter): boolean {
	if ('conditions' in filter) {
		return filter.operator === 'or'
			? filter.conditions.some((child) => matches(record, child))
			: filter.conditions.every((child) => matches(record, child));
	}
	return record[filter.search_attribute] === filter.search_value;
}

const instance = vi.hoisted(() => ({ invalidations: [] as Body[], keyless: false }));

const records = [
	{ id: 't1', name: 'John', note: 'alpha', label: 'x', age: 3 },
	{ id: 't2', name: 'Johanna', note: 'beta', label: 'y', age: 5 },
	{ id: 't3', name: 'John', note: 'gamma', label: 'x', age: 7 },
];

vi.mock('@/config/useInstanceClient', () => {
	const instanceClient = {
		post: async (_url: string, body: Body) => {
			switch (body.operation) {
				case 'describe_table':
					return {
						data: {
							schema: 'data',
							name: 'Thing',
							hash_attribute: instance.keyless ? undefined : 'id',
							audit: true,
							schema_defined: true,
							attributes: [
								{ attribute: 'id', type: 'ID', is_primary_key: !instance.keyless },
								{ attribute: 'name', type: 'String', indexed: {} },
								{ attribute: 'note', type: 'String' },
								{ attribute: 'label', type: 'String', indexed: {}, computed: true },
								{ attribute: 'age', type: 'Int', indexed: {} },
							],
							db_size: 65536,
							sources: [],
							record_count: records.length,
							table_size: 4096,
							db_audit_size: 4096,
						} satisfies InstanceTable,
						status: 200,
					};
				case 'registration_info':
					return { data: { version: '5.5.0' }, status: 200 };
				case 'search_by_value':
					return { data: records, status: 200 };
				case 'search_by_conditions':
					return {
						data: records.filter((record) => body.conditions!.every((condition) => matches(record, condition))),
						status: 200,
					};
				case 'invalidate':
					instance.invalidations.push(body);
					return { data: { invalidated_hashes: ['t1', 't3'], skipped_hashes: [], failed_hashes: [] }, status: 200 };
				default:
					return { data: [], status: 200 };
			}
		},
	};
	const params = { entityId: 'instance-1', instanceClient, entityType: 'instance' };
	return { useInstanceClientIdParams: () => params };
});

vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useStudioConfiguration: () => ({ configuration: { navigation: {} }, isPending: false }),
}));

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
	useInstanceTableInvalidatePermission: (_entity: unknown, _database: string, _table: string, selected?: unknown) => {
		if (!selected) {
			return true;
		}
		selection.asked.push(selected);
		return selection.allowed;
	},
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
	instance.invalidations = [];
	instance.keyless = false;
	route.search = {};
	selection.allowed = true;
	selection.asked = [];
	vi.restoreAllMocks();
});

function renderView() {
	return render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<DatabaseTableView databaseName="data" tableName="Thing" />
		</QueryClientProvider>,
	);
}

// The real grid renders slowly under a loaded test run, well past the one-second default.
const findCell = (name: string) => screen.findByRole('cell', { name }, { timeout: 10_000 });
const invalidateMatching = () => screen.queryByRole('button', { name: 'Invalidate Cache (all matching)' });
const refreshMatching = () => screen.queryByRole('button', { name: 'Refresh from Source (all matching)' });
const question = (name: string | RegExp) => screen.queryByRole('alertdialog', { name });
const answer = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('DatabaseTableView invalidating every record a filter matches', { timeout: 30_000 }, () => {
	it('is not offered without a filter', async () => {
		renderView();
		await findCell('t2');
		expect(invalidateMatching()).toBeNull();
		expect(refreshMatching()).toBeNull();
	});

	it('sends the filter itself, not the page on screen, once confirmed', async () => {
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		route.search = { filters: { name: 'John' } };
		renderView();
		await findCell('t3');
		expect(screen.queryByRole('cell', { name: 't2' })).toBeNull();

		fireEvent.click(invalidateMatching()!);
		const asked = question('Invalidate every cached record in "Thing" that matches the filter?');
		expect(asked!.textContent).toContain('where name = "John", on every page, not only this one.');
		expect(instance.invalidations).toEqual([]);
		answer('Invalidate');

		await vi.waitFor(() => expect(instance.invalidations).toHaveLength(1));
		expect(instance.invalidations[0]).toEqual({
			operation: 'invalidate',
			database: 'data',
			table: 'Thing',
			conditions: [{ attribute: 'name', comparator: 'equals', value: 'John' }],
			operator: 'and',
			refresh: false,
		});
		await vi.waitFor(() =>
			expect(succeeded).toHaveBeenCalledWith('2 records invalidated in "data"."Thing"', expect.anything())
		);
	});

	it("sends an advanced filter's groups as groups, asking for read on each attribute they test", async () => {
		renderView();
		await findCell('t2');
		fireEvent.click(screen.getByRole('button', { name: /advanced filter/i }));
		await screen.findByRole('dialog', { name: 'Filter Thing' });
		fireEvent.mouseDown(screen.getByRole('tab', { name: 'JSON' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Conditions as JSON' }), {
			target: {
				value: JSON.stringify([
					{ search_attribute: 'name', search_type: 'equals', search_value: 'John' },
					{
						operator: 'or',
						conditions: [
							{ search_attribute: 'age', search_type: 'equals', search_value: 3 },
							{ search_attribute: 'age', search_type: 'equals', search_value: 7 },
						],
					},
				]),
			},
		});
		fireEvent.click(screen.getByRole('button', { name: 'Apply Filter' }));
		await vi.waitFor(() => expect(screen.queryByRole('cell', { name: 't2' })).toBeNull());
		expect(selection.asked.at(-1)).toEqual({ primaryKey: 'id', attributes: ['name', 'age'] });

		fireEvent.click(invalidateMatching()!);
		expect(question(/^Invalidate every cached record/)!.textContent).toContain(
			'where name = "John" and (age = 3 or age = 7), on every page',
		);
		answer('Invalidate');

		await vi.waitFor(() => expect(instance.invalidations).toHaveLength(1));
		expect(instance.invalidations[0].conditions).toEqual([
			{ attribute: 'name', comparator: 'equals', value: 'John' },
			{
				operator: 'or',
				conditions: [
					{ attribute: 'age', comparator: 'equals', value: 3 },
					{ attribute: 'age', comparator: 'equals', value: 7 },
				],
			},
		]);
	});

	it('names a list operand as one value, and only a range as two', async () => {
		renderView();
		await findCell('t2');
		fireEvent.click(screen.getByRole('button', { name: /advanced filter/i }));
		await screen.findByRole('dialog', { name: 'Filter Thing' });
		fireEvent.mouseDown(screen.getByRole('tab', { name: 'JSON' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Conditions as JSON' }), {
			target: {
				value: JSON.stringify([
					{ search_attribute: 'name', search_type: 'equals', search_value: ['John', 7] },
					{ search_attribute: 'age', search_type: 'between', search_value: [3, 7] },
				]),
			},
		});
		fireEvent.click(screen.getByRole('button', { name: 'Apply Filter' }));
		await vi.waitFor(() => expect(invalidateMatching()).toBeTruthy());

		fireEvent.click(invalidateMatching()!);
		expect(question(/^Invalidate every cached record/)!.textContent).toContain(
			'where name = ["John", 7] and age between 3 and 7, on every page',
		);
	});

	it('refreshes them from the source once confirmed, a filter no index covers included', async () => {
		route.search = { filters: { note: 'beta' } };
		renderView();
		await screen.findByRole('alertdialog', { name: /^Scan every record in/ });
		answer('Scan anyway');
		await findCell('t2');

		fireEvent.click(refreshMatching()!);
		expect(question('Refresh every cached record in "Thing" that matches the filter from the source?')).not.toBeNull();
		answer('Refresh');

		await vi.waitFor(() => expect(instance.invalidations).toHaveLength(1));
		expect(instance.invalidations[0]).toMatchObject({
			conditions: [{ attribute: 'note', comparator: 'equals', value: 'beta' }],
			refresh: true,
		});
		expect(instance.invalidations[0].ids).toBeUndefined();
	});

	it('is not offered on a table with no primary key, whose records it could not name', async () => {
		instance.keyless = true;
		route.search = { filters: { name: 'John' } };
		renderView();
		await screen.findByRole('columnheader', { name: /name/ }, { timeout: 10_000 });
		expect(invalidateMatching()).toBeNull();
		expect(refreshMatching()).toBeNull();
	});

	it('is not offered for a filter on an attribute the table computes rather than stores', async () => {
		route.search = { filters: { label: 'x' } };
		renderView();
		await findCell('t3');
		expect(screen.queryByRole('cell', { name: 't2' })).toBeNull();
		expect(invalidateMatching()).toBeNull();
	});

	it("is not offered for the rest of a filter with a condition that didn't parse, which isn't applied", async () => {
		const failed = vi.spyOn(toast, 'error').mockImplementation(() => '');
		route.search = { filters: { name: 'John', age: 'abc' } };
		renderView();
		await findCell('t3');
		expect(failed).toHaveBeenCalled();
		expect(screen.getByRole('cell', { name: 't2' })).toBeTruthy();
		expect(invalidateMatching()).toBeNull();
		expect(refreshMatching()).toBeNull();
	});

	it('is not offered for an advanced filter whose JSON had a nonzero number underflow to 0', async () => {
		renderView();
		await findCell('t2');
		fireEvent.click(screen.getByRole('button', { name: /advanced filter/i }));
		await screen.findByRole('dialog', { name: 'Filter Thing' });
		fireEvent.mouseDown(screen.getByRole('tab', { name: 'JSON' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Conditions as JSON' }), {
			target: {
				value: '[{"search_attribute":"name","search_type":"equals","search_value":"John"},'
					+ '{"search_attribute":"age","search_type":"equals","search_value":1e-400}]',
			},
		});
		fireEvent.click(screen.getByRole('button', { name: 'Apply Filter' }));
		await vi.waitFor(() => expect(screen.queryByRole('cell', { name: 't2' })).toBeNull());
		expect(invalidateMatching()).toBeNull();
		expect(refreshMatching()).toBeNull();
	});

	it('is not offered to a role that may not read the attributes it selects on, though selection still is', async () => {
		selection.allowed = false;
		route.search = { filters: { name: 'John' } };
		renderView();
		await findCell('t3');
		expect(invalidateMatching()).toBeNull();
		expect(selection.asked.at(-1)).toEqual({ primaryKey: 'id', attributes: ['name'] });

		fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select record' })[0]);
		expect(screen.getByRole('button', { name: 'Invalidate Cache (1)' })).toBeTruthy();
	});

	it('is not sent once the role or the schema withdraws it while the question is open', async () => {
		const refused = vi.spyOn(toast, 'error').mockImplementation(() => '');
		route.search = { filters: { name: 'John' } };
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const view = () => (
			<QueryClientProvider client={client}>
				<DatabaseTableView databaseName="data" tableName="Thing" />
			</QueryClientProvider>
		);
		const { rerender } = render(view());
		await findCell('t3');
		fireEvent.click(invalidateMatching()!);

		selection.allowed = false;
		rerender(view());
		answer('Invalidate');

		expect(refused).toHaveBeenCalledWith('The filter or your permissions changed', expect.anything());
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(instance.invalidations).toEqual([]);
	});

	it('gives way to the selection actions while rows are checked', async () => {
		route.search = { filters: { name: 'John' } };
		renderView();
		await findCell('t3');
		expect(invalidateMatching()).not.toBeNull();

		fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select record' })[0]);

		expect(invalidateMatching()).toBeNull();
		expect(screen.getByRole('button', { name: 'Invalidate Cache (1)' })).toBeTruthy();
	});
});
