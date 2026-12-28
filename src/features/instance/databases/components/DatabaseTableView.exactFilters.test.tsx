/**
 * @vitest-environment jsdom
 */
import { fakeHarperClient, type FakeHarperRequest } from '@/test/fakeHarperClient';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseTableView } from './DatabaseTableView';

// 9007199254740993, which a double rounds to 2^53: the key of the other owner.
const PAST_2_53 = 2n ** 53n + 1n;

const harper = vi.hoisted(() => ({
	client: undefined as AxiosInstance | undefined,
	requests: [] as FakeHarperRequest[],
	search: {} as { filters?: Record<string, string> },
}));

vi.mock('@tanstack/react-router', () => {
	const params = {};
	return {
		useParams: () => params,
		useSearch: () => harper.search,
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
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: () => true,
	useInstanceOperationAccess: () => false,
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
vi.mock('@/lib/monaco/MonacoEditor', () => ({ Editor: () => null }));

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	harper.search = {};
});

// Harper matches a number and a BigInt by value.
function sameValue(stored: unknown, wanted: unknown): boolean {
	const integral = (value: unknown) => typeof value === 'bigint' || Number.isInteger(value);
	return integral(stored) && integral(wanted)
		? BigInt(stored as number | bigint) === BigInt(wanted as number | bigint)
		: stored === wanted;
}

function connect(baseURL: string, { withBlob = false } = {}) {
	const pets = [
		{ id: 'p1', name: 'pet-A', ownerId: PAST_2_53 },
		{ id: 'p2', name: 'pet-2^53', ownerId: 2n ** 53n },
	];
	const { client, requests } = fakeHarperClient((request) => {
		switch (request.operation) {
			case 'describe_table':
				return {
					body: {
						schema: 'data',
						name: 'pets',
						hash_attribute: 'id',
						attributes: [
							{ attribute: 'id', type: 'ID', is_primary_key: true },
							{ attribute: 'name', type: 'String' },
							{ attribute: 'ownerId', type: 'BigInt', indexed: {} },
							...(withBlob ? [{ attribute: 'photo', type: 'Blob' }] : []),
						],
						record_count: pets.length,
					},
				};
			case 'search_by_value':
				return { body: pets };
			case 'search_by_conditions': {
				const conditions = request.conditions as { search_attribute: string; search_value: unknown }[];
				return {
					body: pets.filter((pet) =>
						conditions.every(({ search_attribute, search_value }) =>
							sameValue(pet[search_attribute as keyof typeof pet], search_value)
						)
					),
				};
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

function grid() {
	return (
		<QueryClientProvider client={queryClient}>
			<DatabaseTableView databaseName="data" tableName="pets" />
		</QueryClientProvider>
	);
}
let queryClient: QueryClient;
function renderGrid() {
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(grid());
}

const searches = () => harper.requests.filter((request) => request.body.operation === 'search_by_conditions');

describe('DatabaseTableView filtering by an integer past 2^53', { timeout: 30_000 }, () => {
	// A relationship chip links here with the owner's key as a URL filter.
	it('finds only the record holding the exact value on a direct connection', async () => {
		harper.search = { filters: { ownerId: '9007199254740993' } };
		connect('https://ins-1.example.com:9925/');
		renderGrid();

		await screen.findByRole('cell', { name: 'pet-A' }, { timeout: 10_000 });
		expect(screen.queryByRole('cell', { name: 'pet-2^53' })).toBeNull();
		expect(searches()).toEqual([{
			cbor: true,
			body: expect.objectContaining({
				conditions: [{ search_attribute: 'ownerId', search_type: 'equals', search_value: PAST_2_53 }],
			}),
		}]);
	});

	it('sends the BigInt in a CBOR body and reads a JSON answer on a table with a Blob', async () => {
		harper.search = { filters: { ownerId: '9007199254740993' } };
		connect('https://ins-1.example.com:9925/', { withBlob: true });
		renderGrid();

		await screen.findByRole('cell', { name: 'pet-A' }, { timeout: 10_000 });
		expect(screen.queryByRole('cell', { name: 'pet-2^53' })).toBeNull();
		expect(searches()).toEqual([{
			cbor: true,
			jsonAnswer: true,
			body: expect.objectContaining({
				conditions: [{ search_attribute: 'ownerId', search_type: 'equals', search_value: PAST_2_53 }],
			}),
		}]);
	});

	it("refuses the filter through Fabric's proxy instead of searching for 2^53", async () => {
		const error = vi.spyOn(toast, 'error');
		harper.search = { filters: { ownerId: '9007199254740993' } };
		connect('https://cm.example.com/Cluster/c-1/operation');
		renderGrid();

		await waitFor(() =>
			expect(error).toHaveBeenCalledWith(
				expect.stringMatching(/^9007199254740993 can't be searched exactly over this connection/),
			), { timeout: 10_000 });
		expect(searches()).toEqual([]);
	});

	it('runs none of the filters when one of them is refused', async () => {
		const error = vi.spyOn(toast, 'error');
		harper.search = { filters: { id: 'p2', ownerId: '9007199254740993' } };
		connect('https://cm.example.com/Cluster/c-1/operation');
		renderGrid();

		await waitFor(() => expect(error).toHaveBeenCalled(), { timeout: 10_000 });
		expect(searches()).toEqual([]);
	});

	it('opens no advanced filter without the refused value', async () => {
		harper.search = { filters: { id: 'p2', ownerId: '9007199254740993' } };
		connect('https://cm.example.com/Cluster/c-1/operation');
		renderGrid();
		const error = vi.spyOn(toast, 'error');
		await waitFor(() => expect(error).toHaveBeenCalled(), { timeout: 10_000 });
		error.mockClear();

		const button = await screen.findByRole<HTMLButtonElement>('button', { name: /advanced filter/i });
		await waitFor(() => expect(button.disabled).toBe(false), { timeout: 10_000 });
		fireEvent.click(button);

		expect(error).toHaveBeenCalledWith(expect.stringContaining("can't be searched exactly over this connection"));
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('keeps the filter it had when the next one is refused', async () => {
		harper.search = { filters: { id: 'p2' } };
		connect('https://cm.example.com/Cluster/c-1/operation');
		const { rerender } = renderGrid();
		await screen.findByRole('cell', { name: 'pet-2^53' }, { timeout: 10_000 });
		const error = vi.spyOn(toast, 'error');

		harper.search = { filters: { ownerId: '9007199254740993' } };
		await act(async () => {
			rerender(grid());
		});

		await waitFor(() => expect(error).toHaveBeenCalled());
		expect(screen.getByRole('cell', { name: 'pet-2^53' })).toBeTruthy();
		expect(screen.queryByRole('cell', { name: 'pet-A' })).toBeNull();
		expect(searches()).toHaveLength(1);
	});

	it('clears a selection when the filter moves from 2^53 to the BigInt past it', async () => {
		harper.search = { filters: { ownerId: '9007199254740992' } };
		connect('https://ins-1.example.com:9925/');
		const { rerender } = renderGrid();

		await screen.findByRole('cell', { name: 'pet-2^53' }, { timeout: 10_000 });
		fireEvent.click(screen.getByRole('checkbox', { name: 'Select record' }));
		expect(screen.getByRole('button', { name: /Delete Selected \(1\)/ })).toBeTruthy();

		harper.search = { filters: { ownerId: '9007199254740993' } };
		await act(async () => {
			rerender(grid());
		});

		await screen.findByRole('cell', { name: 'pet-A' });
		expect(screen.queryByRole('button', { name: /Delete Selected \([1-9]/ })).toBeNull();
		expect(searches().map(({ body }) => (body.conditions as [{ search_value: unknown }])[0].search_value)).toEqual([
			2 ** 53,
			PAST_2_53,
		]);
	});
});
