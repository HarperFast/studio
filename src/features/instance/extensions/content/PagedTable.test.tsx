/**
 * @vitest-environment jsdom
 */
import { SectionsContent } from '@/features/instance/extensions/content/SectionsContent';
import type {
	ExtensionDataSource,
	ExtensionPageRequest,
	ExtensionPageRows,
	ExtensionRecord,
} from '@/features/instance/extensions/dataSource';
import type { ActionsSection, ExtensionAccess, TableSection } from '@/features/instance/extensions/manifest';
import type { InstanceAttribute } from '@/integrations/api/api.patch';
import type { SearchCondition, SearchGroup } from '@/integrations/api/instance/database/getSearchByConditions';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

configure({ asyncUtilTimeout: 5_000 });

beforeAll(() => {
	// Radix Select, in the pager, needs these and jsdom lacks them.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	focusManager.setFocused(undefined);
	onlineManager.setOnline(true);
});

const section: TableSection = {
	type: 'table',
	title: 'Rules',
	database: 'redirects',
	table: 'Rule',
	itemName: 'rule',
	columns: [
		{ attribute: 'id', label: 'Key' },
		{ attribute: 'source', label: 'From' },
		{ attribute: 'target', label: 'To' },
		{ attribute: 'created', label: 'Created' },
	],
	fields: [{ attribute: 'source', label: 'Source', input: 'text' }],
};

const access: ExtensionAccess = {
	tables: [{ database: 'redirects', table: 'Rule', actions: ['read', 'insert', 'update'] }],
	operations: ['purge_rules'],
};

const purge: ActionsSection = {
	type: 'actions',
	actions: [{ label: 'Purge', request: { operation: 'purge_rules' } }],
};

const attributes: InstanceAttribute[] = [
	{ attribute: 'id', type: 'ID', is_primary_key: true },
	{ attribute: 'source', type: 'String', indexed: {} },
	{ attribute: 'target', type: 'String' },
	{ attribute: 'created', type: 'Date', indexed: {} },
];

function searchedText({ conditions }: ExtensionPageRequest): string | undefined {
	const [filter] = conditions ?? [];
	const condition = filter && 'conditions' in filter ? filter.conditions[0] : filter;
	return (condition as SearchCondition | undefined)?.search_value as string | undefined;
}

/** Rows named after what was asked for, so a row on screen says which request it answers. */
function pageOf(request: ExtensionPageRequest): ExtensionPageRows {
	const name = [
		searchedText(request) ?? 'every',
		`by-${request.sort.attribute}-${request.sort.descending ? 'down' : 'up'}`,
		`page-${request.pageIndex + 1}`,
	].join('/');
	return { records: [{ id: name, source: '/old' }], hasNextPage: true };
}

const largeTable = (overrides: Partial<ExtensionDataSource> = {}): ExtensionDataSource => ({
	id: 'test',
	list: vi.fn(async () => ({ records: [], truncated: false })),
	exceedsRowLimit: vi.fn(async () => true),
	listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => pageOf(request)),
	describeAttributes: vi.fn(async () => attributes),
	count: vi.fn(async () => ({ count: 0, bound: 'exact' as const })),
	get: vi.fn(async () => undefined),
	insert: vi.fn(async () => undefined),
	update: vi.fn(async () => undefined),
	remove: vi.fn(async () => undefined),
	send: vi.fn(async () => undefined),
	readOperation: vi.fn(async () => undefined),
	...overrides,
});

function renderTable(
	dataSource = largeTable(),
	shown: TableSection | TableSection[] = section,
	queryClient = new QueryClient(),
) {
	render(
		<QueryClientProvider client={queryClient}>
			<SectionsContent
				sections={[shown, purge].flat()}
				dataSource={dataSource}
				permission={{ super_user: true }}
				access={access}
			/>
		</QueryClientProvider>,
	);
	return dataSource;
}

const requests = (dataSource: ExtensionDataSource) =>
	vi.mocked(dataSource.listPage).mock.calls.map(([, , , , request]) => request);

const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search rules' });

async function nextPage() {
	const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Next page' });
	await waitFor(() => expect(button.disabled).toBe(false));
	fireEvent.click(button);
}

async function readySearchBox() {
	await waitFor(() => expect(searchBox().disabled).toBe(false));
	return searchBox();
}

async function submitSearch(text: string) {
	const box = await readySearchBox();
	fireEvent.change(box, { target: { value: text } });
	fireEvent.submit(box.form!);
}

async function search(text: string) {
	await submitSearch(text);
	fireEvent.click(screen.getByRole('button', { name: 'Scan anyway' }));
}

function returnToTab() {
	return act(async () => {
		focusManager.setFocused(false);
		focusManager.setFocused(true);
	});
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

function httpError(status: number, data: unknown) {
	const config = { headers: new AxiosHeaders() };
	return new AxiosError(`status ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data,
	});
}

/** Harper's refusal of an operation the role's allowlist leaves out (utility/operation_authorization.ts). */
const refusal = (refused: Record<string, string[]>) =>
	httpError(403, {
		error: 'This operation is not authorized due to role restrictions and/or invalid database items',
		unauthorized_access: [],
		invalid_schema_items: [],
		...refused,
	});

/** A large table whose searches answer only when told to, each with rows named after its turn. */
function answeredSearches() {
	const answers: { resolve: () => void; reject: (error: unknown) => void }[] = [];
	const dataSource = largeTable({
		listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
			if (!searchedText(request)) {
				return pageOf(request);
			}
			const turn = answers.length + 1;
			await new Promise<void>((resolve, reject) => answers.push({ resolve, reject }));
			return { records: [{ id: `search ${turn}`, source: '/old' }], hasNextPage: false };
		}),
	});
	return { dataSource, answers };
}

async function saveRule(source: string) {
	fireEvent.change(await screen.findByLabelText('Source'), { target: { value: source } });
	fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('a table section with more rows than Studio loads whole', () => {
	it('reads one page at a time, in key order, and never the whole table', async () => {
		const dataSource = renderTable();
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
		expect(screen.getByText('More than 1 record', { exact: false })).toBeTruthy();
		expect(screen.queryByText(/First 1,000 rows/)).toBeNull();

		await nextPage();
		expect(await screen.findByText('every/by-id-up/page-2')).toBeTruthy();
		expect(dataSource.listPage).toHaveBeenLastCalledWith(
			'redirects',
			'Rule',
			'id',
			['id', 'source', 'target', 'created'],
			{ pageIndex: 1, pageSize: 20, sort: { attribute: 'id', descending: false }, conditions: undefined },
		);
		expect(dataSource.list).not.toHaveBeenCalled();
	});

	it('keeps the last page on screen, but not clickable, while the next loads', async () => {
		let answer = () => {};
		const dataSource = largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (request.pageIndex === 1) {
					await new Promise<void>((resolve) => {
						answer = resolve;
					});
				}
				return pageOf(request);
			}),
		});
		renderTable(dataSource);
		await screen.findByText('every/by-id-up/page-1');
		await nextPage();

		fireEvent.click(screen.getByText('every/by-id-up/page-1'));
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' }).disabled).toBe(true);

		await act(async () => answer());
		fireEvent.click(await screen.findByText('every/by-id-up/page-2'));
		expect(screen.getByRole('dialog')).toBeTruthy();
	});

	it('says before anything is typed that the search is case-sensitive, and what it skips', async () => {
		renderTable();
		const box = await readySearchBox();
		const hint = document.getElementById(box.getAttribute('aria-describedby')!)!;
		expect(hint.textContent).toBe(
			"Press Enter to search. Search is case-sensitive and doesn't look in Created.",
		);
	});

	it("says why there is no search when it can't look in any column", async () => {
		renderTable(largeTable(), { ...section, columns: [{ attribute: 'created', label: 'Created' }] });
		expect(await screen.findByText("Search isn't available here, because it can't look in Created.")).toBeTruthy();
		expect(screen.queryByRole('searchbox')).toBeNull();
		expect(screen.queryByText(/Press Enter/)).toBeNull();
	});

	it('keeps sorting, with no word against it, when a later description fails', async () => {
		const queryClient = new QueryClient();
		const describeAttributes = vi.fn(async () => attributes);
		renderTable(largeTable({ describeAttributes }), section, queryClient);
		await readySearchBox();
		describeAttributes.mockRejectedValue(refusal({ unauthorized_access: ['refused'] }));
		await act(async () => queryClient.refetchQueries({ queryKey: ['test', 'extension-table-attributes'] }));
		await settle();
		expect(queryClient.getQueryState(['test', 'extension-table-attributes', 'redirects', 'Rule'])?.status).toBe(
			'error',
		);
		expect(screen.queryByText(/couldn't read this table's columns/)).toBeNull();
		expect(screen.getByRole('button', { name: 'From' })).toBeTruthy();
	});

	it("asks Browse's full-scan question on Enter, and searches only once the user agrees", async () => {
		const dataSource = renderTable();
		await screen.findByText('every/by-id-up/page-1');
		await nextPage();
		await screen.findByText('every/by-id-up/page-2');

		await submitSearch(' Summer ');
		const question = screen.getByRole('alertdialog');
		expect(question.textContent).toContain('Scan every record in "Rule"?');
		expect(question.textContent).toContain('"id", "source", "target"');
		fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
		await settle();
		expect(requests(dataSource).filter(searchedText)).toEqual([]);
		expect(screen.getByText('every/by-id-up/page-2')).toBeTruthy();

		await search('Summer');
		expect(await screen.findByText('Summer/by-id-up/page-1')).toBeTruthy();
		expect(screen.getByText('Showing records that contain “Summer”.')).toBeTruthy();
		const [group] = requests(dataSource).at(-1)!.conditions as [SearchGroup];
		expect(group).toEqual({
			operator: 'or',
			conditions: ['id', 'source', 'target'].map((attribute) => ({
				search_attribute: attribute,
				search_type: 'contains',
				search_value: 'Summer',
			})),
		});
	});

	it('goes back to every record when the box is cleared', async () => {
		renderTable();
		await search('Summer');
		await screen.findByText('Summer/by-id-up/page-1');
		await nextPage();
		await screen.findByText('Summer/by-id-up/page-2');

		fireEvent.change(searchBox(), { target: { value: '' } });
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
		expect(screen.queryByText(/Showing records/)).toBeNull();
	});

	it('never lets a search that answers late replace a newer one', async () => {
		const answers = new Map<string | undefined, () => void>();
		const dataSource = largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				const text = searchedText(request);
				if (text) {
					await new Promise<void>((resolve) => answers.set(text, resolve));
				}
				return pageOf(request);
			}),
		});
		renderTable(dataSource);
		await search('slow');
		expect(screen.getByText('Reading every record to find “slow”…')).toBeTruthy();
		await search('quick');
		await act(async () => answers.get('quick')!());
		expect(await screen.findByText('quick/by-id-up/page-1')).toBeTruthy();

		await act(async () => answers.get('slow')!());
		await settle();
		expect(screen.getByText('quick/by-id-up/page-1')).toBeTruthy();
		expect(screen.queryByText('slow/by-id-up/page-1')).toBeNull();
	});

	it('stays on the page when text that was never searched is cleared', async () => {
		renderTable();
		await nextPage();
		await screen.findByText('every/by-id-up/page-2');
		const box = await readySearchBox();
		fireEvent.change(box, { target: { value: 'S' } });
		fireEvent.change(box, { target: { value: '' } });
		await settle();
		expect(screen.getByText('every/by-id-up/page-2')).toBeTruthy();
	});

	it('says it is reading every record again while a search turns its page', async () => {
		let answer = () => {};
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (request.pageIndex === 1) {
					await new Promise<void>((resolve) => {
						answer = resolve;
					});
				}
				return pageOf(request);
			}),
		}));
		await search('Summer');
		await screen.findByText('Showing records that contain “Summer”.');
		await nextPage();
		expect(await screen.findByText('Reading every record to find “Summer”…')).toBeTruthy();
		expect(screen.queryByText(/Showing records/)).toBeNull();
		await act(async () => answer());
		expect(await screen.findByText('Showing records that contain “Summer”.')).toBeTruthy();
	});

	it("offers the way back from a page that can't be read, which takes the pager with it", async () => {
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (request.pageIndex === 1) {
					throw refusal({ unauthorized_access: ['refused'] });
				}
				return pageOf(request);
			}),
		}));
		await nextPage();
		expect(await screen.findByRole('alert')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Previous page' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Go back to the first 20 rows' }));
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
	});

	it('sorts on the server, by indexed columns only, from the first page', async () => {
		renderTable();
		await readySearchBox();
		expect(screen.queryByRole('button', { name: 'To' })).toBeNull();
		await nextPage();
		await screen.findByText('every/by-id-up/page-2');

		fireEvent.click(screen.getByRole('button', { name: 'From' }));
		expect(await screen.findByText('every/by-source-up/page-1')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'From' }));
		expect(await screen.findByText('every/by-source-down/page-1')).toBeTruthy();
	});

	it("never shows the last order's rows under a new one", async () => {
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (request.sort.attribute === 'source') {
					await new Promise(() => {});
				}
				return pageOf(request);
			}),
		}));
		await readySearchBox();
		await screen.findByText('every/by-id-up/page-1');
		fireEvent.click(screen.getByRole('button', { name: 'From' }));
		await waitFor(() => expect(screen.queryByText('every/by-id-up/page-1')).toBeNull());
	});

	it('offers the way back from a page size that fails', async () => {
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (request.pageSize !== 20) {
					throw refusal({ unauthorized_access: ['refused'] });
				}
				return pageOf(request);
			}),
		}));
		await screen.findByText('every/by-id-up/page-1');
		fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
		fireEvent.keyDown(screen.getAllByRole('option').at(-1)!, { key: 'Enter' });
		expect(await screen.findByRole('alert')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Go back to the first 20 rows' }));
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
	});

	it('searches again on Enter once a late description changes which columns it looks in', async () => {
		const describeAttributes = vi.fn(async () => attributes);
		describeAttributes.mockRejectedValueOnce(refusal({ unauthorized_access: ['refused'] }));
		const dataSource = renderTable(largeTable({ describeAttributes }));
		await search('Summer');
		await screen.findByText('Summer/by-id-up/page-1');
		const searched = () =>
			(requests(dataSource).filter(searchedText).at(-1)!.conditions as [SearchGroup])[0].conditions
				.map((condition) => (condition as SearchCondition).search_attribute);
		expect(searched()).toEqual(['id', 'source', 'target', 'created']);

		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await screen.findByText(/doesn't look in Created/);
		await search('Summer');
		await waitFor(() => expect(searched()).toEqual(['id', 'source', 'target']));
	});

	it("says a sort leaves out records without that value, and offers the order that doesn't", async () => {
		renderTable();
		await readySearchBox();
		await screen.findByText('every/by-id-up/page-1');
		expect(screen.queryByText(/left out/)).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'From' }));
		expect(await screen.findByText(/Records with no From are left out while the table is sorted by it/)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Include them' }));
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
		expect(screen.queryByText(/left out/)).toBeNull();
	});

	it("doesn't repeat a search on the section's timer or on focus, and says so, while a plain page does refresh", async () => {
		const dataSource = largeTable();
		renderTable(dataSource, { ...section, refreshSeconds: 10 });
		await readySearchBox();
		vi.useFakeTimers({ shouldAdvanceTime: true });
		// The first page's own timer started before the fake one, so page 2's is the one watched.
		await nextPage();
		await screen.findByText('every/by-id-up/page-2');
		const plain = requests(dataSource).length;
		await act(async () => vi.advanceTimersByTimeAsync(10_500));
		expect(requests(dataSource).length).toBeGreaterThan(plain);

		await search('Summer');
		await screen.findByText('Summer/by-id-up/page-1');
		expect(screen.getByText(/A search isn't repeated on a timer. Press Refresh to search again/)).toBeTruthy();
		const searches = () => requests(dataSource).filter(searchedText).length;
		await act(async () => vi.advanceTimersByTimeAsync(120_000));
		await act(async () => {
			focusManager.setFocused(false);
			focusManager.setFocused(true);
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(searches()).toBe(1);

		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await waitFor(() => expect(searches()).toBe(2));
	});

	it('closes the editor once a save lands, and keeps the old rows shut until the search is repeated', async () => {
		const { dataSource, answers } = answeredSearches();
		renderTable(dataSource);
		await search('Summer');
		await act(async () => answers[0].resolve());
		expect(await screen.findByText('1 matching record')).toBeTruthy();
		fireEvent.click(await screen.findByText('search 1'));
		await saveRule('/new');
		expect(screen.queryByText('1 matching record')).toBeNull();
		expect(dataSource.update).toHaveBeenCalledTimes(1);
		expect(answers).toHaveLength(2);
		expect(screen.getByText('Reading every record to find “Summer”…')).toBeTruthy();
		expect(screen.queryByText(/Showing records/)).toBeNull();
		fireEvent.click(screen.getByText('search 1'));
		expect(screen.queryByRole('dialog')).toBeNull();

		await act(async () => answers[1].reject(httpError(503, 'Service Unavailable')));
		expect(await screen.findByRole('alert')).toBeTruthy();
		expect(screen.queryByText(/Showing records/)).toBeNull();
		expect(screen.queryByText('1 matching record')).toBeNull();
		fireEvent.click(screen.getByText('search 1'));
		expect(screen.queryByRole('dialog')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await act(async () => answers[2].resolve());
		fireEvent.click(await screen.findByText('search 3'));
		expect(screen.getByRole('dialog')).toBeTruthy();
	});

	it("starts a search's first read again when a record is added during it", async () => {
		const { dataSource, answers } = answeredSearches();
		renderTable(dataSource);
		await search('Summer');
		fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
		await saveRule('/summer');
		expect(answers).toHaveLength(2);

		await act(async () => answers[0].resolve());
		await settle();
		expect(screen.queryByText('search 1')).toBeNull();
		await act(async () => answers[1].resolve());
		expect(await screen.findByText('search 2')).toBeTruthy();
	});

	it("starts a search's first read again when an action runs during it", async () => {
		const { dataSource, answers } = answeredSearches();
		renderTable(dataSource);
		await search('Summer');
		fireEvent.click(screen.getByRole('button', { name: 'Purge' }));
		await waitFor(() => expect(answers).toHaveLength(2));
		await act(async () => answers[0].resolve());
		await settle();
		expect(screen.queryByText('search 1')).toBeNull();
	});

	it('drops an older read of a page the user has left when they save on the next', async () => {
		const answers: (() => void)[] = [];
		let reading = 'old';
		const dataSource = largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, { pageIndex }) => {
				const id = `${reading} page ${pageIndex + 1}`;
				if (reading === 'refreshed') {
					await new Promise<void>((resolve) => answers.push(resolve));
				}
				return { records: [{ id, source: '/old' }], hasNextPage: true };
			}),
		});
		renderTable(dataSource);
		await screen.findByText('old page 1');
		reading = 'refreshed';
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await waitFor(() => expect(answers).toHaveLength(1));

		reading = 'later';
		await nextPage();
		fireEvent.click(await screen.findByText('later page 2'));
		await saveRule('/new');
		await act(async () => answers[0]());
		fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
		expect(await screen.findByText('later page 1')).toBeTruthy();
	});

	it('reads every page again after Refresh, each when it is shown', async () => {
		let reading = 'old';
		const dataSource = renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, { pageIndex }) => ({
				records: [{ id: `${reading} page ${pageIndex + 1}` }],
				hasNextPage: true,
			})),
		}));
		await nextPage();
		await screen.findByText('old page 2');
		fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
		await screen.findByText('old page 1');

		reading = 'new';
		const reads = requests(dataSource).length;
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await screen.findByText('new page 1');
		await settle();
		expect(requests(dataSource).slice(reads).map(({ pageIndex }) => pageIndex)).toEqual([0]);
		await nextPage();
		expect(await screen.findByText('new page 2')).toBeTruthy();
	});

	it("doesn't repeat another section's search of the same table on Refresh", async () => {
		const keys: TableSection = { ...section, title: 'Keys', columns: section.columns.slice(0, 2), fields: undefined };
		const dataSource = renderTable(largeTable(), [keys, section]);
		await search('Summer');
		await screen.findByText('Showing records that contain “Summer”.');
		const reads = requests(dataSource).length;

		fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
		await waitFor(() => expect(requests(dataSource).length).toBeGreaterThan(reads));
		await settle();
		expect(requests(dataSource).slice(reads).map(searchedText)).toEqual([undefined]);
	});

	it('keeps rows from before a save shut, once the search is cleared, until they are read again', async () => {
		let refused = false;
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (refused && !searchedText(request)) {
					throw refusal({ unauthorized_access: ['refused'] });
				}
				return pageOf(request);
			}),
		}));
		await screen.findByText('every/by-id-up/page-1');
		await search('Summer');
		fireEvent.click(await screen.findByText('Summer/by-id-up/page-1'));
		await saveRule('/new');

		refused = true;
		fireEvent.change(searchBox(), { target: { value: '' } });
		fireEvent.click(screen.getByText('every/by-id-up/page-1'));
		expect(screen.queryByRole('dialog')).toBeNull();
		await screen.findByRole('alert');
		fireEvent.click(screen.getByText('every/by-id-up/page-1'));
		expect(screen.queryByRole('dialog')).toBeNull();

		refused = false;
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
		fireEvent.click(screen.getByText('every/by-id-up/page-1'));
		expect(screen.getByRole('dialog')).toBeTruthy();
	});

	it('keeps rows open through a timed read, even one that fails, and on a later return to their page', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let answer: Promise<void> = Promise.resolve();
		const dataSource = renderTable(
			largeTable({
				listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
					await answer;
					return pageOf(request);
				}),
			}),
			{ ...section, refreshSeconds: 10 },
		);
		const opens = async (page: string) => {
			fireEvent.click(screen.getByText(page));
			fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		};
		await nextPage();
		await screen.findByText('every/by-id-up/page-2');
		let refuse = (_error: unknown) => {};
		answer = new Promise<void>((_resolve, reject) => {
			refuse = reject;
		});
		answer.catch(() => {});
		const reads = requests(dataSource).length;
		await act(async () => vi.advanceTimersByTimeAsync(10_500));
		expect(requests(dataSource).length).toBeGreaterThan(reads);
		await opens('every/by-id-up/page-2');

		await act(async () => refuse(refusal({ unauthorized_access: ['refused'] })));
		await screen.findByRole('alert');
		await opens('every/by-id-up/page-2');

		answer = new Promise(() => {});
		fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
		await opens('every/by-id-up/page-1');
	});

	it('says that nothing matched, on the first page and on a later one', async () => {
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) =>
				searchedText(request) === 'zzz' || request.pageIndex === 1
					? { records: [], hasNextPage: false }
					: pageOf(request)
			),
		}));
		await search('zzz');
		expect(await screen.findByText('No matches for “zzz”.')).toBeTruthy();
		expect(screen.queryByText(/Showing records/)).toBeNull();

		await search('Summer');
		await screen.findByText('Showing records that contain “Summer”.');
		await nextPage();
		expect(await screen.findByText('No more matches for “Summer”.')).toBeTruthy();
	});

	it("doesn't say there are no results when a read is waiting for the connection", async () => {
		renderTable();
		await readySearchBox();
		await screen.findByText('every/by-id-up/page-1');
		act(() => onlineManager.setOnline(false));
		fireEvent.click(screen.getByRole('button', { name: 'From' }));
		await waitFor(() => expect(screen.queryByText('every/by-id-up/page-1')).toBeNull());
		expect(screen.queryByText('No results.')).toBeNull();

		act(() => onlineManager.setOnline(true));
		expect(await screen.findByText('every/by-source-up/page-1')).toBeTruthy();
	});

	it("doesn't say there are no results while the table's size is waiting for the connection", async () => {
		onlineManager.setOnline(false);
		const dataSource = renderTable();
		await settle();
		expect(dataSource.exceedsRowLimit).not.toHaveBeenCalled();
		expect(screen.getByRole('table')).toBeTruthy();
		expect(screen.queryByText('No results.')).toBeNull();

		act(() => onlineManager.setOnline(true));
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
	});

	it('puts focus back in the search box when the scan question closes', async () => {
		renderTable();
		await submitSearch('Summer');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(document.activeElement).toBe(searchBox()));

		act(() => searchBox().blur());
		await search('Summer');
		await waitFor(() => expect(document.activeElement).toBe(searchBox()));
	});

	it('keeps the search when an action leaves few enough rows to load whole', async () => {
		const exceedsRowLimit = vi.fn(async () => false).mockResolvedValueOnce(true);
		const dataSource = renderTable(largeTable({ exceedsRowLimit }));
		await search('Summer');
		await screen.findByText('Summer/by-id-up/page-1');
		fireEvent.click(screen.getByRole('button', { name: 'Purge' }));
		await waitFor(() => expect(requests(dataSource).filter(searchedText)).toHaveLength(2));
		await returnToTab();
		await settle();
		expect(screen.getByText('Showing records that contain “Summer”.')).toBeTruthy();
		expect(searchBox().value).toBe('Summer');
	});

	it('drops a search that a late description leaves no column for', async () => {
		const describeAttributes = vi.fn(async () => attributes);
		describeAttributes.mockRejectedValueOnce(refusal({ unauthorized_access: ['refused'] }));
		renderTable(
			largeTable({
				describeAttributes,
				listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => ({
					records: [{ id: 'a', created: searchedText(request) ?? 'every' }],
					hasNextPage: false,
				})),
			}),
			{ ...section, columns: [{ attribute: 'created', label: 'Created' }] },
		);
		await search('Summer');
		await screen.findByText('Summer');
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		expect(await screen.findByText(/Search isn't available here/)).toBeTruthy();
		expect(await screen.findByText('every')).toBeTruthy();
		expect(screen.queryByText(/Showing records/)).toBeNull();
	});
});

describe("a table section the viewer's role can't fully read", () => {
	it('says at once that the role is refused, with what Harper refused, and no empty table', async () => {
		const dataSource = renderTable(largeTable({
			exceedsRowLimit: vi.fn(async () => {
				throw refusal({ invalid_schema_items: ["Table 'redirects.Rule' does not exist"] });
			}),
		}));
		expect((await screen.findByRole('alert')).textContent).toContain(
			"Your role isn't allowed to read this, or it no longer exists. An administrator can change what your role may read. "
				+ "Harper's answer: Table 'redirects.Rule' does not exist.",
		);
		expect(screen.queryByText('No results.')).toBeNull();
		expect(dataSource.exceedsRowLimit).toHaveBeenCalledTimes(1);
	});

	it('says a search is refused, and leaves the box to go back from it', async () => {
		renderTable(largeTable({
			listPage: vi.fn(async (_database, _table, _primaryKey, _attributes, request) => {
				if (searchedText(request)) {
					throw refusal({ unauthorized_access: ["Operation 'search_by_conditions' is not permitted"] });
				}
				return pageOf(request);
			}),
		}));
		await search('Summer');
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain("Studio couldn't load the matches in redirects.Rule");
		expect(alert.textContent).toContain(
			"Your role isn't allowed to read this. An administrator can change what your role may read. "
				+ "Harper's answer: Operation 'search_by_conditions' is not permitted.",
		);
		expect(screen.queryByText('No results.')).toBeNull();
		expect(screen.queryByText(/Showing records/)).toBeNull();

		fireEvent.change(searchBox(), { target: { value: '' } });
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
	});

	it("still pages and searches a table it can't describe, saying why nothing sorts", async () => {
		renderTable(largeTable({
			describeAttributes: vi.fn(async () => {
				throw refusal({ unauthorized_access: ["Operation 'describe_table' is not permitted"] });
			}),
		}));
		expect(
			await screen.findByText(
				/so it can't sort by them, and a search may match dates and yes\/no values as they are stored/,
			),
		)
			.toBeTruthy();
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Key' })).toBeNull();
		await search('Summer');
		expect(await screen.findByText('Summer/by-id-up/page-1')).toBeTruthy();
	});

	it("keeps the search box and the reason while the description is tried again on the tab's return", async () => {
		const describeAttributes = vi.fn(async (): Promise<InstanceAttribute[]> => new Promise(() => {}));
		describeAttributes.mockRejectedValueOnce(
			refusal({ unauthorized_access: ["Operation 'describe_table' is not permitted"] }),
		);
		renderTable(largeTable({ describeAttributes }));
		const note = await screen.findByText(/couldn't read this table's columns/);
		const reason = note.textContent;
		await returnToTab();
		await waitFor(() => expect(describeAttributes).toHaveBeenCalledTimes(2));
		await settle();
		expect(searchBox().disabled).toBe(false);
		expect(screen.getByText(/couldn't read this table's columns/).textContent).toBe(reason);
	});

	it("recovers on the section's timer when the first question about its size fails", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let down = true;
		const exceedsRowLimit = vi.fn(async () => {
			if (down) {
				throw httpError(503, 'Service Unavailable');
			}
			return true;
		});
		renderTable(largeTable({ exceedsRowLimit }), { ...section, refreshSeconds: 10 });
		await act(async () => vi.advanceTimersByTimeAsync(8_000));
		expect(screen.getByRole('alert')).toBeTruthy();
		down = false;
		await act(async () => vi.advanceTimersByTimeAsync(10_500));
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
	});
});

describe('a table section Studio loads whole', () => {
	const small = (records: ExtensionRecord[]) =>
		largeTable({
			exceedsRowLimit: vi.fn(async () => false),
			list: vi.fn(async () => ({ records, truncated: false })),
		});
	const shownKeys = () => [...document.querySelectorAll('tbody tr')].map((row) => row.querySelector('td')?.textContent);

	it('searches as the user types, in any case, with no question and nothing more read', async () => {
		const dataSource = renderTable(small([{ id: 'a', source: '/Summer' }, { id: 'b', source: '/winter' }]));
		await screen.findByText('/winter');
		fireEvent.change(searchBox(), { target: { value: 'summer' } });
		expect(shownKeys()).toEqual(['a']);
		expect(screen.queryByText(/case-sensitive/)).toBeNull();
		expect(dataSource.list).toHaveBeenCalledTimes(1);
		expect(dataSource.listPage).not.toHaveBeenCalled();
		expect(dataSource.describeAttributes).not.toHaveBeenCalled();
	});

	it('sorts any column in the browser, keeping records without a value, last', async () => {
		renderTable(small([{ id: 'a', target: null }, { id: 'b', target: '/z' }, { id: 'c', target: '/y' }]));
		await screen.findByText('/z');
		fireEvent.click(screen.getByRole('button', { name: 'To' }));
		expect(shownKeys()).toEqual(['c', 'b', 'a']);
		fireEvent.click(screen.getByRole('button', { name: 'To' }));
		expect(shownKeys()).toEqual(['b', 'c', 'a']);
	});

	it("reads its rows, but not its size, again on the section's timer", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const dataSource = renderTable(small([{ id: 'a' }]), { ...section, refreshSeconds: 10 });
		await screen.findByText('a');
		await act(async () => vi.advanceTimersByTimeAsync(20_500));
		expect(dataSource.list).toHaveBeenCalledTimes(3);
		expect(dataSource.exceedsRowLimit).toHaveBeenCalledTimes(1);
	});

	it('is read a page at a time once it has grown past the limit', async () => {
		const queryClient = new QueryClient();
		const dataSource = largeTable({
			exceedsRowLimit: vi.fn(async () => false),
			list: vi.fn(async () => ({ records: [{ id: 'first' }], truncated: true })),
		});
		renderTable(dataSource, section, queryClient);
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
		expect(screen.queryByText('first')).toBeNull();

		cleanup();
		queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey.includes('rows') });
		renderTable(dataSource, section, queryClient);
		expect(await screen.findByText('every/by-id-up/page-1')).toBeTruthy();
		expect(dataSource.list).toHaveBeenCalledTimes(1);
	});
});
