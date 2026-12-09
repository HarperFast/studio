/**
 * @vitest-environment jsdom
 */
import { fakeHarperClient, type FakeHarperRequest } from '@/test/fakeHarperClient';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseTableView } from './DatabaseTableView';

const KEY = 2n ** 54n + 1n;

const harper = vi.hoisted(() => ({
	client: undefined as AxiosInstance | undefined,
	requests: [] as FakeHarperRequest[],
	attributeType: 'BigInt',
	failCborList: false,
}));

vi.mock('@tanstack/react-router', () => {
	const params = {};
	const search = {};
	return {
		useParams: () => params,
		useSearch: () => search,
		Link: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
	};
});
vi.mock('@/config/useInstanceClient', () => {
	const byClient = new Map<unknown, { entityId: string; instanceClient: unknown; entityType: string }>();
	return {
		useInstanceClientIdParams: () => {
			if (!byClient.has(harper.client)) {
				byClient.set(harper.client, { entityId: 'instance-1', instanceClient: harper.client, entityType: 'instance' });
			}
			return byClient.get(harper.client)!;
		},
	};
});
vi.mock('@/hooks/useAuth', () => ({
	useStaffPermission: () => false,
	useInstanceAuth: () => ({ user: { role: { permission: { super_user: true } } } }),
}));
vi.mock('@/hooks/usePermissions', () => ({
	useInstanceBrowseManagePermission: () => true,
	useInstanceImportDataPermission: () => true,
	useInstanceImportCapabilities: () => ({
		methods: { sample: true, file: true, url: true },
		allowsSource: () => true,
		allowsDestination: () => true,
	}),
	useInstanceSchemaTablePermission: () => true,
	useInstanceSchemaTableReadDenied: () => false,
	useInstanceTablePutPermission: () => true,
	useInstanceTableInvalidatePermission: () => false,
}));
vi.mock('./PickColumnsDropdown', () => ({ PickColumnsDropdown: () => null }));
vi.mock('@/hooks/useMonacoTheme', () => ({ useMonacoTheme: () => 'light' }));
vi.mock('@/lib/monaco/MonacoEditor', () => ({
	Editor: ({ value, options }: { value?: string; options?: { readOnly?: boolean } }) => (
		<textarea data-testid="editor" data-readonly={String(Boolean(options?.readOnly))} readOnly value={value ?? ''} />
	),
}));

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function connect(baseURL: string, attributeType = 'BigInt', keys: unknown[] = [KEY]) {
	harper.attributeType = attributeType;
	harper.failCborList = false;
	const stored = new Map<unknown, Record<string, unknown>>(keys.map((key) => [key, { id: key, name: 'Rex' }]));
	const { client, requests } = fakeHarperClient((request, cbor) => {
		switch (request.operation) {
			case 'describe_table':
				return {
					body: {
						schema: 'data',
						name: 'pets',
						hash_attribute: 'id',
						attributes: [
							{ attribute: 'id', type: 'ID', is_primary_key: true },
							{ attribute: 'name', type: harper.attributeType },
						],
						record_count: stored.size,
					},
				};
			case 'search_by_value':
				return cbor && harper.failCborList
					? { status: 500, body: { error: 'Iterable/blob should be serialized as iterator' } }
					: { body: [...stored.values()] };
			case 'search_by_id':
				return { body: (request.ids as unknown[]).flatMap((key) => stored.get(key) ?? []) };
			case 'search_by_conditions': {
				const [{ search_value }] = request.conditions as [{ search_value: unknown }];
				return { body: [...stored.values()].filter((record) => record.id === search_value) };
			}
			case 'delete': {
				const deleted = request.hash_values as unknown[];
				deleted.forEach((key) => stored.delete(key));
				return { body: { message: 'deleted', deleted_hashes: deleted, skipped_hashes: [] } };
			}
			case 'registration_info':
				return { body: { version: '5.4.3' } };
			default:
				return { body: [] };
		}
	}, baseURL);
	harper.client = client;
	harper.requests = requests;
}

function renderGrid() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={queryClient}>
			<DatabaseTableView databaseName="data" tableName="pets" />
		</QueryClientProvider>,
	);
	return queryClient;
}

const sent = (operation: string) => harper.requests.filter((request) => request.body.operation === operation);

describe('DatabaseTableView with keys past 2^53', { timeout: 30_000 }, () => {
	it('lists, opens and deletes a BigInt-keyed record exactly on a direct connection', async () => {
		connect('https://ins-1.example.com:9925/');
		renderGrid();

		const cell = await screen.findByRole('cell', { name: String(KEY) }, { timeout: 10_000 });
		expect(sent('search_by_value').every((request) => request.cbor)).toBe(true);
		await act(async () => {
			fireEvent.click(cell);
		});

		const dialog = await screen.findByRole('dialog');
		await waitFor(() => expect(within(dialog).getByTestId('editor').getAttribute('data-readonly')).toBe('false'));
		expect((within(dialog).getByTestId('editor') as HTMLTextAreaElement).value).toContain(`${KEY}n`);
		expect(sent('search_by_id')).toEqual([]);
		expect(sent('search_by_conditions')).toEqual([expect.objectContaining({
			cbor: true,
			body: expect.objectContaining({
				conditions: [{ search_attribute: 'id', search_type: 'equals', search_value: KEY }],
			}),
		})]);

		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: /Delete Record/ }));
		});

		await waitFor(() => expect(sent('delete')).toHaveLength(1));
		expect(sent('delete')[0]).toEqual({ cbor: true, body: expect.objectContaining({ hash_values: [KEY] }) });
	});

	it('opens a record keyed by a double past 2^53 from a page read over CBOR', async () => {
		connect('https://ins-1.example.com:9925/', 'String', [2 ** 55]);
		renderGrid();

		const cell = await screen.findByRole('cell', { name: '36028797018963968' }, { timeout: 10_000 });
		await act(async () => {
			fireEvent.click(cell);
		});

		const dialog = await screen.findByRole('dialog');
		await waitFor(() => expect(within(dialog).getByTestId('editor').getAttribute('data-readonly')).toBe('false'));
		expect(within(dialog).queryByText("This record's key is too large to look up")).toBeNull();
		expect(sent('search_by_id')).toEqual([{ cbor: true, body: expect.objectContaining({ ids: [2 ** 55] }) }]);
	});

	it('bulk-deletes keys past 2^53 from a page read over CBOR', async () => {
		connect('https://ins-1.example.com:9925/', 'String', [KEY, 2 ** 55]);
		renderGrid();

		await screen.findByRole('cell', { name: String(KEY) }, { timeout: 10_000 });
		for (const checkbox of screen.getAllByRole('checkbox', { name: 'Select record' })) {
			fireEvent.click(checkbox);
		}
		fireEvent.click(screen.getByRole('button', { name: /Delete Selected \(2\)/ }));
		await act(async () => {
			fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
		});

		await waitFor(() => expect(sent('delete')).toHaveLength(1));
		expect(sent('delete')[0]).toEqual({
			cbor: true,
			body: expect.objectContaining({ hash_values: expect.arrayContaining([KEY, 2 ** 55]) }),
		});
	});

	it('keeps refusing to look up a key the proxy may have rounded', async () => {
		connect('https://cm.example.com/Cluster/c-1/operation');
		renderGrid();

		const cell = await screen.findByRole('cell', { name: '18014398509481984' }, { timeout: 10_000 });
		expect(sent('search_by_value').every((request) => !request.cbor)).toBe(true);
		await act(async () => {
			fireEvent.click(cell);
		});

		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByText("This record's key is too large to look up")).toBeTruthy();
		expect(sent('search_by_id')).toEqual([]);
		expect(sent('search_by_conditions')).toEqual([]);
		expect(within(dialog).queryByRole('button', { name: /Delete Record/ })).toBeNull();
	});

	it('keeps refusing a key read as JSON after the list switches to CBOR', async () => {
		connect('https://ins-1.example.com:9925/', 'Blob');
		const queryClient = renderGrid();

		const cell = await screen.findByRole('cell', { name: '18014398509481984' }, { timeout: 10_000 });
		await act(async () => {
			fireEvent.click(cell);
		});
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByText("This record's key is too large to look up")).toBeTruthy();

		harper.attributeType = 'String';
		await act(async () => {
			await queryClient.invalidateQueries();
		});
		await waitFor(() => expect(sent('search_by_value').some((request) => request.cbor)).toBe(true));

		expect(within(dialog).getByText("This record's key is too large to look up")).toBeTruthy();
		expect(sent('search_by_id')).toEqual([]);
		expect(sent('search_by_conditions')).toEqual([]);
	});

	// A JSON read rounds the BigInt key to 2^54, which the second record holds exactly.
	it('drops a selection made on a JSON page when the same rows come back over CBOR', async () => {
		connect('https://ins-1.example.com:9925/', 'String', [KEY, 2 ** 54, 7]);
		harper.failCborList = true;
		const queryClient = renderGrid();

		const checkboxes = await screen.findAllByRole('checkbox', { name: 'Select record' }, { timeout: 10_000 });
		// A JSON page may have rounded the keys past 2^53, so only the small key can be selected on it.
		const selectable = checkboxes.filter((checkbox) => !checkbox.hasAttribute('disabled'));
		expect(selectable).toHaveLength(1);
		fireEvent.click(selectable[0]);
		expect(screen.getByRole('button', { name: /Delete Selected \([1-9]/ })).toBeTruthy();

		harper.failCborList = false;
		await act(async () => {
			await queryClient.invalidateQueries();
		});
		await screen.findByRole('cell', { name: '18014398509481985' });

		expect(screen.queryByRole('button', { name: /Delete Selected \([1-9]/ })).toBeNull();
	});

	it('lists a table with a Blob attribute as JSON even on a direct connection', async () => {
		connect('https://ins-1.example.com:9925/', 'Blob');
		renderGrid();

		await screen.findByRole('cell', { name: '18014398509481984' }, { timeout: 10_000 });
		expect(sent('search_by_value').length).toBeGreaterThan(0);
		expect(sent('search_by_value').every((request) => !request.cbor)).toBe(true);
	});
});
