/**
 * @vitest-environment jsdom
 */
import { SectionsContent } from '@/features/instance/extensions/content/SectionsContent';
import {
	type ExtensionDataSource,
	type ExtensionRecord,
	PartialWriteError,
	UnconfirmedWriteError,
} from '@/features/instance/extensions/dataSource';
import {
	type ChartSection,
	type CodeSection,
	type ExtensionAccess,
	type ExtensionAction,
	type ExtensionSection,
	type ExtensionTableGrant,
	type FormSection,
	type OperationTableSection,
	type StatsSection,
	type TableSection,
} from '@/features/instance/extensions/manifest';
import { NODE_PALETTE } from '@/features/instance/status/analytics/lib/nodeColors';
import type { SeriesData } from '@/features/instance/status/analytics/types/analytics';
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import type { ColumnDef } from '@/lib/table';
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import {
	focusManager,
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
	useQuery,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const table = vi.hoisted(() => ({ columns: [] as ColumnDef<ExtensionRecord>[] }));
interface DrawnChart {
	ariaLabel: string;
	data: SeriesData;
	yAxis?: unknown;
	xTickFormatter?: (timestamp: number) => string;
}
const charts = vi.hoisted(() => ({ drawn: [] as { kind: string; props: DrawnChart }[] }));
const copyText = vi.hoisted(() => vi.fn());
const downloads = vi.hoisted(() => ({ saved: [] as { blob: Blob; filename: string }[] }));

vi.mock('@/hooks/useCopyToClipboard', () => ({ useCopyTextToClipboard: () => copyText }));
vi.mock('@/lib/download', () => ({
	triggerBlobDownload: (blob: Blob, filename: string) => downloads.saved.push({ blob, filename }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

// Recharts draws nothing in jsdom, so each chart records what it was given.
vi.mock('@/features/instance/status/analytics/primitives/LineChart', () => ({
	LineChart: (props: DrawnChart) => {
		charts.drawn.push({ kind: 'line', props });
		return <div role="img" aria-label={props.ariaLabel} />;
	},
}));
vi.mock('@/features/instance/status/analytics/primitives/StackedAreaChart', () => ({
	StackedAreaChart: (props: DrawnChart) => {
		charts.drawn.push({ kind: 'stacked-area', props });
		return <div role="img" aria-label={props.ariaLabel} />;
	},
}));

vi.mock('@/components/SimpleBrowseDataTable', () => ({
	SimpleBrowseDataTable: ({ columns, data, onRowClick, children }: {
		columns: ColumnDef<ExtensionRecord>[];
		data: ExtensionRecord[];
		onRowClick?: (row: { original: ExtensionRecord }) => void;
		children: React.ReactNode;
	}) => {
		table.columns = columns;
		return (
			<div>
				{children}
				{data.map((record) => (
					<div key={String(record.id)}>
						<button type="button" onClick={() => onRowClick?.({ original: record })}>
							row {String(record.id)}
						</button>
						{columns.map((column) => (
							<span key={column.id} data-testid={`${String(record.id)}.${column.id}`}>
								{typeof column.cell === 'function'
									? column.cell({ row: { original: record } } as Parameters<typeof column.cell>[0])
									: null}
							</span>
						))}
					</div>
				))}
			</div>
		);
	},
}));

beforeAll(() => {
	// Radix Select, in the record editor, needs these and jsdom lacks them.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	charts.drawn = [];
	downloads.saved = [];
});

const section: TableSection = {
	type: 'table',
	database: 'redirects',
	table: 'Rule',
	itemName: 'rule',
	columns: [{ attribute: 'source', label: 'Source' }],
	fields: [{ attribute: 'source', label: 'Source', input: 'text', required: true }],
};

const form: FormSection = {
	type: 'form',
	title: 'Settings',
	database: 'redirects',
	table: 'Settings',
	recordId: 'default',
	fields: [{ attribute: 'origin', label: 'Origin', input: 'text' }],
};

const grant = (table: string, ...actions: ExtensionTableGrant['actions']): ExtensionAccess => ({
	tables: [{ database: 'redirects', table, actions }],
});

const ruleAccess = grant('Rule', 'read', 'insert', 'update', 'delete');

/** What a registered operation answers in these tests, unless one says otherwise. */
const summary = {
	connections: { live: 2_318, peak: 2_847, region: 'us-east', healthy: true, nodes: [{ name: 'a' }] },
	builds: [{ id: 'b1', build: '3.4.1', clients: 812 }, { id: 'b2', build: '3.2.7', clients: 96 }],
};

function testDataSource(): ExtensionDataSource {
	return {
		id: 'test',
		list: vi.fn(async () => ({ records: [{ id: 'r1', source: '/old', hits: 9 }], truncated: false })),
		exceedsRowLimit: vi.fn(async () => false),
		listPage: vi.fn(async () => ({ records: [], hasNextPage: false })),
		describeAttributes: vi.fn(async () => []),
		count: vi.fn(async () => ({ count: 42, bound: 'exact' as const })),
		get: vi.fn(async () => ({ id: 'default', origin: 'https://a.example' })),
		insert: vi.fn(async () => undefined),
		update: vi.fn(async () => undefined),
		remove: vi.fn(),
		send: vi.fn(async () => undefined),
		readOperation: vi.fn(async () => summary),
	};
}

// No retries, so a failed read shows at once. Failures reach the app's global toast, unless they opt out.
const testQueryClient = () =>
	new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false } },
	});

function renderSections(
	sections: ExtensionSection[],
	access?: ExtensionAccess,
	permission: LocalRolePermission = { super_user: true },
	dataSource = testDataSource(),
	queryClient = testQueryClient(),
) {
	render(
		<QueryClientProvider client={queryClient}>
			<SectionsContent sections={sections} dataSource={dataSource} permission={permission} access={access} />
		</QueryClientProvider>,
		// A section that throws is caught by its own boundary; React would log it otherwise.
		{ onCaughtError: () => {} },
	);
	return dataSource;
}

const renderTable = () => renderSections([section], ruleAccess);

function save(source: string) {
	fireEvent.change(screen.getByLabelText(/Source/), { target: { value: source } });
	fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

describe('SectionsContent table', () => {
	it("keeps its record dialog 560px on a wide screen, where the base dialog's own cap would win", async () => {
		renderTable();
		fireEvent.click(await screen.findByRole('button', { name: /Add rule/i }));
		const { className } = screen.getByRole('dialog');
		expect(className).toContain('lg:max-w-[560px]');
		expect(className).not.toContain('lg:max-w-2xl');
	});

	it('adds with insert, so a taken key fails instead of overwriting that row', async () => {
		const dataSource = renderTable();
		fireEvent.click(await screen.findByRole('button', { name: /Add rule/i }));
		save('/new');
		await waitFor(() => expect(dataSource.insert).toHaveBeenCalledWith('redirects', 'Rule', { source: '/new' }, 'id'));
		expect(dataSource.update).not.toHaveBeenCalled();
	});

	it("edits with update, writing only the form's fields and the key", async () => {
		const dataSource = renderTable();
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		save('/changed');
		await waitFor(() =>
			expect(dataSource.update).toHaveBeenCalledWith('redirects', 'Rule', { id: 'r1', source: '/changed' }, 'id')
		);
		expect(dataSource.insert).not.toHaveBeenCalled();
	});

	it("names the section's own key to every write, so the answer is checked against it", async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.list).mockResolvedValue({
			records: [{ id: 'r1', path: '/p', source: '/old' }],
			truncated: false,
		});
		renderSections([{ ...section, primaryKey: 'path' }], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		save('/changed');
		await waitFor(() =>
			expect(dataSource.update).toHaveBeenCalledWith('redirects', 'Rule', { path: '/p', source: '/changed' }, 'path')
		);
		fireEvent.click(await screen.findByRole('button', { name: /Add rule/i }));
		save('/new');
		await waitFor(() =>
			expect(dataSource.insert).toHaveBeenCalledWith('redirects', 'Rule', { source: '/new' }, 'path')
		);
	});

	it('writes only the fields the user changed, not ones the record lacked (read back as null)', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.list).mockResolvedValue({
			records: [{ id: 'r1', source: '/old', note: null }],
			truncated: false,
		});
		renderSections(
			[{
				...section,
				fields: [...(section.fields ?? []), { attribute: 'note', label: 'Note', input: 'text' }],
			}],
			ruleAccess,
			undefined,
			dataSource,
		);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		save('/changed');
		await waitFor(() =>
			expect(dataSource.update).toHaveBeenCalledWith('redirects', 'Rule', { id: 'r1', source: '/changed' }, 'id')
		);
	});

	it('offers no editor, and says why, when the parser dropped fields it could not draw', async () => {
		renderSections([{
			...section,
			fields: undefined,
			editingUnsupported: { cause: 'newer-studio', reason: 'Its field "colour" uses the input "color".' },
		}], ruleAccess);
		const row = await screen.findByRole('button', { name: 'row r1' });
		expect(screen.getByText('Editing needs a newer Studio').closest('[title]')?.getAttribute('title')).toBe(
			'Its field "colour" uses the input "color".',
		);
		expect(screen.queryByRole('button', { name: /Add rule/i })).toBeNull();
		fireEvent.click(row);
		expect(screen.queryByRole('dialog')).toBeNull();
	});
});

describe('SectionsContent declared reads', () => {
	it('never loads a table its page does not declare, and says so in its place', async () => {
		const dataSource = renderSections([
			{ ...section, title: 'Secrets', table: 'Secret' },
			section,
		], grant('Rule', 'read'));
		await screen.findByRole('button', { name: 'row r1' });
		const note = screen.getByRole('note');
		expect(note.textContent).toContain('Secrets');
		expect(note.textContent).toContain("It reads redirects.Secret, which this page doesn't declare.");
		expect(dataSource.list).toHaveBeenCalledTimes(1);
		expect(dataSource.list).toHaveBeenCalledWith('redirects', 'Rule', 'id', ['id', 'source']);
	});

	it('shows an undeclared count as a dash saying why, and counts the declared one', async () => {
		const dataSource = renderSections([{
			type: 'stats',
			items: [
				{ label: 'Rules', value: { kind: 'count', database: 'redirects', table: 'Rule' } },
				{ label: 'Secrets', value: { kind: 'count', database: 'redirects', table: 'Secret' } },
			],
		}], grant('Rule', 'read'));
		expect(await screen.findByText('42')).toBeTruthy();
		const reason = "It reads redirects.Secret, which this page doesn't declare.";
		expect(screen.getByTitle(reason).textContent).toBe(`—${reason}`);
		expect(dataSource.count).toHaveBeenCalledTimes(1);
		expect(dataSource.count).toHaveBeenCalledWith('redirects', 'Rule', undefined);
	});

	it('never loads the record of a form whose table its page does not declare', async () => {
		const dataSource = renderSections([form, section], grant('Rule', 'read'));
		await screen.findByRole('button', { name: 'row r1' });
		expect(screen.getByRole('note').textContent).toContain(
			"It reads redirects.Settings, which this page doesn't declare.",
		);
		expect(dataSource.get).not.toHaveBeenCalled();
		expect(screen.queryByLabelText('Origin')).toBeNull();
	});

	it('declares nothing for a page with no access at all', async () => {
		const dataSource = renderSections([section]);
		expect(screen.getByRole('note').textContent).toContain('It reads redirects.Rule');
		await Promise.resolve();
		expect(dataSource.list).not.toHaveBeenCalled();
	});
});

describe('SectionsContent declared writes', () => {
	it('offers no editor on a page that declares only reading, even to a super user, and says so', async () => {
		renderSections([section], grant('Rule', 'read'));
		const row = await screen.findByRole('button', { name: 'row r1' });
		expect(screen.getByText('Read-only on this page').closest('[title]')?.getAttribute('title')).toBe(
			"This page doesn't declare insert, update or delete on redirects.Rule.",
		);
		expect(screen.queryByRole('button', { name: /Add rule/i })).toBeNull();
		fireEvent.click(row);
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('offers each of Add, Save and Delete only for the action its page declares', async () => {
		renderSections([section], grant('Rule', 'read', 'insert'));
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.getByRole('button', { name: /Add rule/i })).toBeTruthy();
		cleanup();

		renderSections([section], grant('Rule', 'read', 'update'));
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
		expect(screen.queryByRole('button', { name: /Add rule/i })).toBeNull();
		cleanup();

		renderSections([section], grant('Rule', 'read', 'delete'));
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it("still needs the viewer's role to grant a declared write", async () => {
		const reader: LocalRolePermission = {
			super_user: false,
			redirects: {
				tables: { Rule: { read: true, insert: false, update: false, delete: false, attribute_permissions: [] } },
			},
		};
		renderSections([section], ruleAccess, reader);
		await screen.findByRole('button', { name: 'row r1' });
		expect(screen.getByText('Read-only for your role')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Add rule/i })).toBeNull();
	});

	it('saves a form only when its page declares the update', async () => {
		renderSections([form], grant('Settings', 'read'));
		const origin = await screen.findByDisplayValue('https://a.example');
		expect((origin as HTMLInputElement).disabled).toBe(true);
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		cleanup();

		const dataSource = renderSections([form], grant('Settings', 'read', 'update'));
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(dataSource.update).toHaveBeenCalledWith('redirects', 'Settings', {
				id: 'default',
				origin: 'https://b.example',
			}, 'id')
		);
	});
});

describe('SectionsContent action confirmation', () => {
	const access: ExtensionAccess = { ...ruleAccess, operations: ['cache_flush'] };
	const disable = {
		label: 'Disable all',
		request: { operation: 'update', database: 'redirects', table: 'Rule', records: [{ id: 'r1', enabled: false }] },
	};

	it('asks before a table write it was not told to confirm, showing the request it will send', async () => {
		const dataSource = renderSections([{ type: 'actions', actions: [disable] }], access);
		fireEvent.click(screen.getByRole('button', { name: 'Disable all' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('Studio will send update to redirects.Rule:');
		expect(screen.getByLabelText('Request').textContent).toBe(JSON.stringify(disable.request, null, 2));
		expect(dataSource.send).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Disable all' }));
		await waitFor(() => expect(dataSource.send).toHaveBeenCalledWith(disable.request));
	});

	it("shows the request beneath the author's own confirmation text", async () => {
		renderSections([{
			type: 'actions',
			actions: [{
				label: 'Flush',
				confirm: 'Every request misses until the cache warms up again.',
				request: { operation: 'cache_flush', scope: 'all' },
			}],
		}], access);
		fireEvent.click(screen.getByRole('button', { name: 'Flush' }));
		const dialog = await screen.findByRole('alertdialog');
		const text = dialog.textContent ?? '';
		expect(text.indexOf('Every request misses')).toBeLessThan(
			text.indexOf('Studio will send the cache_flush operation:'),
		);
		expect(screen.getByLabelText('Request').textContent).toContain('"scope": "all"');
	});

	it('asks before a destructive action even without author text, and runs a plain one at once', async () => {
		const dataSource = renderSections([{
			type: 'actions',
			actions: [
				{ label: 'Purge', variant: 'destructive', request: { operation: 'cache_flush' } },
				{ label: 'Refresh', request: { operation: 'cache_flush' } },
			],
		}], access);
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await waitFor(() => expect(dataSource.send).toHaveBeenCalledTimes(1));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Purge' }));
		expect((await screen.findByRole('alertdialog')).textContent).toContain(
			'Studio will send the cache_flush operation:',
		);
	});

	it("never offers, or sends, one of Harper's own operations", () => {
		const dataSource = renderSections([{
			type: 'actions',
			actions: [{ label: 'Describe', request: { operation: 'describe_all' } }],
		}], { operations: ['describe_all'] });
		const button = screen.getByRole('button', { name: 'Describe' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(screen.getByText("Describe_all is one of Harper's own operations, which a page can't send.").id)
			.toBe(button.getAttribute('aria-describedby'));
		fireEvent.click(button);
		expect(dataSource.send).not.toHaveBeenCalled();
	});

	it("doesn't offer an action needing an optional grant the viewer's role lacks", () => {
		const optional: ExtensionAccess = {
			tables: [{ database: 'redirects', table: 'Rule', actions: ['read'] }],
			optional: { tables: [{ database: 'redirects', table: 'Rule', actions: ['update'] }] },
		};
		const reader: LocalRolePermission = {
			super_user: false,
			redirects: {
				tables: {
					Rule: { read: true, insert: false, update: false, delete: false, attribute_permissions: [] },
				},
			},
		};
		const dataSource = renderSections([{ type: 'actions', actions: [disable] }], optional, reader);
		const button = screen.getByRole('button', { name: 'Disable all' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(screen.getByText('Your role cannot update redirects.Rule.')).toBeTruthy();
		fireEvent.click(button);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(dataSource.send).not.toHaveBeenCalled();
		cleanup();
		renderSections([{ type: 'actions', actions: [disable] }], optional);
		expect((screen.getByRole('button', { name: 'Disable all' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('warns that a table write Harper applied to only some records partly took effect, and reads the page again', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dataSource = testDataSource();
		const partly = 'Harper updated 1 of 2 records. A record is skipped when nothing is stored under its primary key.';
		vi.mocked(dataSource.send).mockRejectedValue(new PartialWriteError(partly));
		renderSections([section, { type: 'actions', actions: [disable] }], access, undefined, dataSource);
		await screen.findByRole('button', { name: 'row r1' });
		fireEvent.click(screen.getByRole('button', { name: 'Disable all' }));
		fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disable all' }));
		await waitFor(() =>
			expect(toast.warning).toHaveBeenCalledWith('Disable all only partly took effect', { description: partly })
		);
		await waitFor(() => expect(dataSource.list).toHaveBeenCalledTimes(2));
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		logged.mockRestore();
	});
});

describe('SectionsContent placeholders', () => {
	it('draws a placeholder section as a note in its place, saying why', () => {
		renderSections([
			{ type: 'text', body: 'Before' },
			{ type: 'unsupported', title: 'Traffic', cause: 'newer-studio', reason: 'Its type "heatmap" is newer.' },
			{ type: 'unsupported', cause: 'unreadable', reason: 'It has no body.' },
		]);
		const [newer, unreadable] = screen.getAllByRole('note');
		expect(newer.textContent).toContain('Traffic');
		expect(newer.textContent).toContain('This section needs a newer version of Studio');
		expect(newer.textContent).toContain('Its type "heatmap" is newer.');
		expect(unreadable.textContent).toContain("Studio couldn't read this section");
		expect(unreadable.textContent).toContain('It has no body.');
		expect(screen.getByText('Before')).toBeTruthy();
	});

	it('draws every stat and action, even two sharing a label', () => {
		const logged = vi.spyOn(console, 'error');
		renderSections([
			{
				type: 'stats',
				items: [
					{ label: 'Hits', value: { kind: 'static', value: 'today 4' } },
					{ label: 'Hits', value: { kind: 'static', value: 'week 30' } },
				],
			},
			{
				type: 'actions',
				actions: [
					{ label: 'Flush', request: { operation: 'cache_flush' } },
					{ label: 'Flush', request: { operation: 'cache_flush', scope: 'all' } },
				],
			},
		], { operations: ['cache_flush'] });
		expect(screen.getByText('today 4')).toBeTruthy();
		expect(screen.getByText('week 30')).toBeTruthy();
		expect(screen.getAllByRole('button', { name: 'Flush' })).toHaveLength(2);
		// No warning that two children share a key.
		expect(logged).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it('draws a stat it cannot show as a dash, keeping its label and saying why', () => {
		const dataSource = renderSections([{
			type: 'stats',
			items: [{ label: 'P95', value: { kind: 'unsupported', cause: 'newer-studio', reason: 'Its kind is newer.' } }],
		}]);
		expect(screen.getByText('P95')).toBeTruthy();
		const dash = screen.getByTitle('Its kind is newer.');
		expect(dash.textContent).toBe('—Its kind is newer.');
		expect(dataSource.count).not.toHaveBeenCalled();
	});

	it('draws an action this Studio cannot run as disabled, with the reason written beside it', () => {
		const access: ExtensionAccess = { operations: ['export_rules', 'prerender_refresh'] };
		const dataSource = renderSections([{
			type: 'actions',
			actions: [
				{
					label: 'Export',
					request: { operation: 'export_rules' },
					unsupported: { cause: 'newer-studio', reason: 'It requires "downloads".' },
				},
				{ label: 'Refresh', request: { operation: 'prerender_refresh' } },
			],
		}], access);
		const exportButton = screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
		expect(exportButton.disabled).toBe(true);
		expect(screen.getByText('It requires "downloads".').id).toBe(exportButton.getAttribute('aria-describedby'));
		fireEvent.click(exportButton);
		expect(dataSource.send).not.toHaveBeenCalled();
		const refresh = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement;
		expect(refresh.disabled).toBe(false);
		expect(refresh.getAttribute('aria-describedby')).toBeNull();
	});
});

/** What Harper stores and returns for `{"toString": null}`, which `String()` throws on. */
const unprintable = (): unknown => JSON.parse('{"toString":null}');

function listing(...records: ExtensionRecord[]) {
	const dataSource = testDataSource();
	vi.mocked(dataSource.list).mockResolvedValue({ records, truncated: false });
	return dataSource;
}

/** What the data table searches and sorts the first column by. */
const firstAccessor = () =>
	(table.columns[0] as unknown as { accessorFn: (record: ExtensionRecord) => unknown }).accessorFn;

describe('SectionsContent stored values', () => {
	it('draws a value String() throws on in every format, and leaves it searchable', async () => {
		const formats = ['text', 'code', 'badge', 'number', 'datetime'] as const;
		const dataSource = listing({ id: 'r1', ...Object.fromEntries(formats.map((format) => [format, unprintable()])) });
		renderSections(
			[{
				...section,
				columns: formats.map((format) => ({ attribute: format, label: format, format })),
			}],
			ruleAccess,
			undefined,
			dataSource,
		);
		await screen.findByRole('button', { name: 'row r1' });
		for (const format of formats) {
			expect(screen.getByTestId(`r1.${format}`).textContent).toBe('{"toString":null}');
		}
		// The table's search calls String() on what the accessor returns.
		expect(String(firstAccessor()({ id: 'r1', text: unprintable() }))).toBe('{"toString":null}');
	});

	it('never reads an attribute a record lacks from Object.prototype', async () => {
		const dataSource = listing({ id: 'r1' });
		renderSections(
			[{ ...section, columns: [{ attribute: 'constructor', label: 'Maker' }] }],
			ruleAccess,
			undefined,
			dataSource,
		);
		expect((await screen.findByTestId('r1.constructor')).textContent).toBe('—');
		expect(firstAccessor()({ id: 'r1' })).toBeUndefined();
	});

	it("colours a badge only from its own variants, so a value named like Object's members is plain", async () => {
		const dataSource = listing({ id: 'r1', status: 'constructor' }, { id: 'r2', status: 'fresh' });
		renderSections(
			[{ ...section, columns: [{ attribute: 'status', label: 'Status', format: 'badge' }] }],
			ruleAccess,
			undefined,
			dataSource,
		);
		expect((await screen.findByTestId('r1.status')).firstElementChild?.className).toContain('bg-secondary/40');
		expect(screen.getByTestId('r2.status').firstElementChild?.className).toContain('bg-green/40');
	});

	it('writes out a datetime that is not a date as it is stored', async () => {
		const dataSource = listing({ id: 'r1', at: 'last tuesday' }, { id: 'r2', at: 0 });
		renderSections(
			[{ ...section, columns: [{ attribute: 'at', label: 'At', format: 'datetime' }] }],
			ruleAccess,
			undefined,
			dataSource,
		);
		expect((await screen.findByTestId('r1.at')).textContent).toBe('last tuesday');
		expect(screen.getByTestId('r2.at').textContent).toBe(new Date(0).toLocaleString());
	});

	it('edits a record whose values String() throws on, and names it when deleting', async () => {
		const dataSource = listing({ id: 'r1', source: unprintable(), code: unprintable() });
		renderSections(
			[{
				...section,
				fields: [
					{ attribute: 'source', label: 'Source', input: 'text' },
					{ attribute: 'code', label: 'Code', input: 'select', options: [{ value: 301, label: 'Moved' }] },
				],
			}],
			ruleAccess,
			undefined,
			dataSource,
		);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		expect((screen.getByLabelText('Source') as HTMLInputElement).value).toBe('{"toString":null}');
		expect(screen.getByRole('combobox')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText('{"toString":null}', { selector: 'span.font-semibold' })).toBeTruthy();
	});

	it("treats a field named like Object's members as empty until it is filled in", async () => {
		const dataSource = renderSections([{
			...section,
			fields: [{ attribute: 'constructor', label: 'Maker', input: 'text', required: true }],
		}], ruleAccess);
		fireEvent.click(await screen.findByRole('button', { name: /Add rule/i }));
		expect((screen.getByLabelText(/Maker/) as HTMLInputElement).value).toBe('');
		fireEvent.submit(screen.getByRole('button', { name: 'Save' }).closest('form')!);
		expect(await screen.findByText('Maker is required.')).toBeTruthy();
		expect(dataSource.insert).not.toHaveBeenCalled();
	});
});

describe('SectionsContent section failures', () => {
	it('draws a section that fails to render as a note in its place, and its siblings as usual', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		renderSections([
			{ type: 'text', body: 'Before' },
			{ type: 'text', title: 'Broken', body: 42 as unknown as string },
			section,
		], ruleAccess);
		const note = screen.getByRole('note');
		expect(note.textContent).toContain('Broken');
		expect(note.textContent).toContain("This section couldn't be shown");
		expect(screen.getByText('Before')).toBeTruthy();
		expect(await screen.findByRole('button', { name: 'row r1' })).toBeTruthy();
		// The root onCaughtError reports it to RUM; console.error would count it twice.
		expect(warn).toHaveBeenCalledWith('[extension section] render failed', expect.any(TypeError));
		warn.mockRestore();
	});

	it("tries a section again once the page's configuration changes", () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const queryClient = testQueryClient();
		const draw = (sections: ExtensionSection[]) => (
			<QueryClientProvider client={queryClient}>
				<SectionsContent sections={sections} dataSource={testDataSource()} permission={undefined} access={undefined} />
			</QueryClientProvider>
		);
		const { rerender } = render(draw([{ type: 'text', body: 42 as unknown as string }]), { onCaughtError: () => {} });
		expect(screen.getByText("This section couldn't be shown")).toBeTruthy();
		rerender(draw([{ type: 'text', body: 'Fixed' }]));
		expect(screen.getByText('Fixed')).toBeTruthy();
		warn.mockRestore();
	});
});

describe('SectionsContent failed reads', () => {
	const restarting = new Error('Harper is restarting');

	it('shows rows that failed to load as an error with Retry, never as an empty table', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.list).mockRejectedValueOnce(restarting);
		renderSections([section], ruleAccess, undefined, dataSource);
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain("Studio couldn't load redirects.Rule");
		expect(alert.textContent).toContain('Harper is restarting');
		expect(screen.queryByRole('button', { name: /Refresh/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /Add rule/i })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByRole('button', { name: 'row r1' })).toBeTruthy();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(dataSource.list).toHaveBeenCalledTimes(2);
	});

	it('shows a record that failed to load as an error with Retry, with nothing to edit or save', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.get).mockRejectedValueOnce(restarting);
		renderSections([form], grant('Settings', 'read', 'update'), undefined, dataSource);
		expect((await screen.findByRole('alert')).textContent).toContain("Studio couldn't load redirects.Settings");
		expect(screen.queryByLabelText('Origin')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByDisplayValue('https://a.example')).toBeTruthy();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('keeps Save disabled while a later read of the record fails', async () => {
		const dataSource = testDataSource();
		const queryClient = testQueryClient();
		renderSections([form], grant('Settings', 'read', 'update'), undefined, dataSource, queryClient);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
		vi.mocked(dataSource.get).mockRejectedValueOnce(restarting);
		await queryClient.refetchQueries();
		expect(await screen.findByRole('alert')).toBeTruthy();
		const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		fireEvent.submit(save.closest('form')!);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(dataSource.update).not.toHaveBeenCalled();
	});
});

describe('SectionsContent table reads', () => {
	it('reads only the key and the attributes its columns and fields use, and keys the rows by them', async () => {
		const dataSource = testDataSource();
		const queryClient = testQueryClient();
		renderSections(
			[{
				...section,
				primaryKey: 'path',
				columns: [{ attribute: 'path', label: 'Path' }, { attribute: 'status', label: 'Status' }],
				fields: [
					{ attribute: 'status', label: 'Status', input: 'text' },
					{ attribute: 'target', label: 'Target', input: 'url' },
				],
			}],
			ruleAccess,
			undefined,
			dataSource,
			queryClient,
		);
		await waitFor(() =>
			expect(dataSource.list).toHaveBeenCalledWith('redirects', 'Rule', 'path', ['path', 'status', 'target'])
		);
		expect(queryClient.getQueryCache().getAll().map((query) => query.queryKey)).toContainEqual(
			['test', 'extension-table', 'redirects', 'Rule', 'rows', 'path', ['path', 'status', 'target']],
		);
	});

	it('does not read the rows again when the window regains focus soon after', async () => {
		const dataSource = renderTable();
		await screen.findByRole('button', { name: 'row r1' });
		try {
			focusManager.setFocused(false);
			focusManager.setFocused(true);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(dataSource.list).toHaveBeenCalledTimes(1);
		} finally {
			focusManager.setFocused(undefined);
		}
	});
});

describe('SectionsContent primary keys', () => {
	const keyed: TableSection = {
		...section,
		fields: [{ attribute: 'id', label: 'Key', input: 'text' }, ...(section.fields ?? [])],
	};

	it("shows an existing record's key but won't edit it, since a save never changes it", async () => {
		renderSections([keyed], ruleAccess);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		const key = screen.getByLabelText('Key') as HTMLInputElement;
		expect(key.value).toBe('r1');
		expect(key.disabled).toBe(true);
		expect((screen.getByLabelText(/Source/) as HTMLInputElement).disabled).toBe(false);
	});

	it('lets Add set the key of a new record', async () => {
		const dataSource = renderSections([keyed], ruleAccess);
		fireEvent.click(await screen.findByRole('button', { name: /Add rule/i }));
		const key = screen.getByLabelText('Key') as HTMLInputElement;
		expect(key.disabled).toBe(false);
		fireEvent.change(key, { target: { value: 'r2' } });
		save('/new');
		await waitFor(() =>
			expect(dataSource.insert).toHaveBeenCalledWith('redirects', 'Rule', { id: 'r2', source: '/new' }, 'id')
		);
	});

	it("shows a form's key but won't edit it, since the form always saves its own record", async () => {
		renderSections(
			[{ ...form, fields: [{ attribute: 'id', label: 'Key', input: 'text' }, ...form.fields] }],
			grant('Settings', 'read', 'update'),
		);
		const key = await screen.findByDisplayValue('default') as HTMLInputElement;
		expect(key.disabled).toBe(true);
		expect((screen.getByLabelText('Origin') as HTMLInputElement).disabled).toBe(false);
	});

	it("names a form's own key to its save, whether it updates the record or creates it", async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.get).mockResolvedValue({ slug: 'default', origin: 'https://a.example' });
		renderSections(
			[{ ...form, primaryKey: 'slug' }],
			grant('Settings', 'read', 'insert', 'update'),
			undefined,
			dataSource,
		);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(dataSource.update).toHaveBeenCalledWith(
				'redirects',
				'Settings',
				{ slug: 'default', origin: 'https://b.example' },
				'slug',
			)
		);
		cleanup();

		vi.mocked(dataSource.get).mockResolvedValue(undefined);
		renderSections(
			[{ ...form, primaryKey: 'slug' }],
			grant('Settings', 'read', 'insert', 'update'),
			undefined,
			dataSource,
		);
		// The field is drawn, disabled, while the read is out; one typed into then would be reset by it.
		await waitFor(() => expect((screen.getByLabelText('Origin') as HTMLInputElement).disabled).toBe(false));
		fireEvent.change(screen.getByLabelText('Origin'), { target: { value: 'https://c.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(dataSource.insert).toHaveBeenCalledWith(
				'redirects',
				'Settings',
				{ slug: 'default', origin: 'https://c.example' },
				'slug',
			)
		);
	});
});

function requestConfig(operation: string) {
	return {
		method: 'post',
		data: JSON.stringify({ operation }),
		headers: new AxiosHeaders(),
	} as InternalAxiosRequestConfig;
}

/** A write that got no answer: the connection dropped after it went out, so it may have landed. */
function unanswered(operation: string) {
	return new AxiosError('Network Error', AxiosError.ERR_NETWORK, requestConfig(operation));
}

/** A write Harper answered by refusing it. */
function refused(operation: string, error: string) {
	const config = requestConfig(operation);
	return new AxiosError('Request failed with status code 400', AxiosError.ERR_BAD_REQUEST, config, undefined, {
		status: 400,
		statusText: '',
		headers: {},
		config,
		data: { error },
	});
}

describe('SectionsContent writes without an answer', () => {
	const silenced = () => vi.spyOn(console, 'error').mockImplementation(() => {});

	/**
	 * A failed delete closes its confirmation, or its re-armed Delete button invites the retry the message
	 * warns against, and says so once: no global toast beside it, and one RUM report.
	 */
	const expectDeleteSettled = async (logged: ReturnType<typeof silenced>) => {
		await waitFor(() => expect(screen.queryByText('Are you sure you want to delete this rule?')).toBeNull());
		expect(toast.error).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledTimes(1);
	};

	it("says Studio couldn't confirm an edit, reads the rows again, and still reports the failure", async () => {
		const logged = silenced();
		const failure = unanswered('update');
		const dataSource = testDataSource();
		vi.mocked(dataSource.update).mockRejectedValue(failure);
		renderSections([section], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		save('/changed');
		expect(
			await screen.findByText(
				"Studio couldn't confirm whether the rule was saved. Check the table before you try again.",
			),
		).toBeTruthy();
		await waitFor(() => expect(dataSource.list).toHaveBeenCalledTimes(2));
		// Shown inline only, so no global toast says the same thing again; console.error is its RUM report.
		expect(toast.error).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledWith(failure);
		logged.mockRestore();
	});

	it("says Studio couldn't confirm an add", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.insert).mockRejectedValue(unanswered('insert'));
		renderSections([section], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: /Add rule/i }));
		save('/new');
		expect(
			await screen.findByText(
				"Studio couldn't confirm whether the rule was added. Check the table before you try again.",
			),
		).toBeTruthy();
		await waitFor(() => expect(dataSource.list).toHaveBeenCalledTimes(2));
		logged.mockRestore();
	});

	it("keeps a refusal Harper answered a plain failure, and doesn't read the rows again", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.update).mockRejectedValue(refused('update', "unknown attribute 'colour'"));
		renderSections([section], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		save('/changed');
		expect(await screen.findByText("unknown attribute 'colour'")).toBeTruthy();
		expect(screen.queryByText(/couldn't confirm/)).toBeNull();
		expect(dataSource.list).toHaveBeenCalledTimes(1);
		expect(toast.error).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it.each([
		['got no answer', unanswered('delete')],
		["got an answer that doesn't say", new UnconfirmedWriteError('no deleted_hashes')],
	])("says Studio couldn't confirm a delete that %s, and reads the rows again", async (_case, failure) => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.remove).mockRejectedValue(failure);
		renderSections([section], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!);
		expect(
			await screen.findByText(
				"Studio couldn't confirm whether the rule was deleted. Check the table before you try again.",
			),
		).toBeTruthy();
		await waitFor(() => expect(dataSource.list).toHaveBeenCalledTimes(2));
		await expectDeleteSettled(logged);
		logged.mockRestore();
	});

	it('toasts a save that fails after its dialog closed, which no one would see inline', async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		let fail: (error: unknown) => void = () => {};
		vi.mocked(dataSource.update).mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
		renderSections([section], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		save('/changed');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		fail(unanswered('update'));
		await waitFor(() =>
			expect(toast.warning).toHaveBeenCalledWith(
				"Studio couldn't confirm whether the rule was saved. Check the table before you try again.",
			)
		);
		vi.mocked(toast.warning).mockClear();

		fireEvent.click(screen.getByRole('button', { name: 'row r1' }));
		vi.mocked(dataSource.update).mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
		save('/again');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		fail(refused('update', "unknown attribute 'colour'"));
		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith("The rule wasn't saved", {
				description: "unknown attribute 'colour'",
			})
		);
		expect(toast.warning).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it('keeps a delete Harper skipped a plain failure', async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.remove).mockRejectedValue(
			new Error('Harper skipped it: nothing is stored under that key any more.'),
		);
		renderSections([section], ruleAccess, undefined, dataSource);
		fireEvent.click(await screen.findByRole('button', { name: 'row r1' }));
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!);
		expect(await screen.findByText('Harper skipped it: nothing is stored under that key any more.')).toBeTruthy();
		expect(dataSource.list).toHaveBeenCalledTimes(1);
		await expectDeleteSettled(logged);
		logged.mockRestore();
	});

	it("says Studio couldn't confirm a form's save, and reads the record again", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.update).mockRejectedValue(unanswered('update'));
		renderSections([form], grant('Settings', 'read', 'update'), undefined, dataSource);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(
			await screen.findByText(
				"Studio couldn't confirm whether your changes were saved. Check the record before you save again.",
			),
		).toBeTruthy();
		await waitFor(() => expect(dataSource.get).toHaveBeenCalledTimes(2));
		// The record read back without the edit, so the edit and the warning both stay.
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://b.example');
		expect(screen.getByText(/couldn't confirm whether your changes were saved/)).toBeTruthy();
		expect(toast.error).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
	});

	it("keeps a form's save Harper refused a plain failure, shown once beside the form", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.update).mockRejectedValue(refused('update', "unknown attribute 'origin'"));
		renderSections([form], grant('Settings', 'read', 'update'), undefined, dataSource);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByText("unknown attribute 'origin'")).toBeTruthy();
		expect(screen.queryByText(/couldn't confirm/)).toBeNull();
		expect(dataSource.get).toHaveBeenCalledTimes(1);
		expect(toast.error).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
	});

	it("toasts a form's save that settles after the form is gone, which no one would see inline", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		let fail: (error: unknown) => void = () => {};
		vi.mocked(dataSource.update).mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
		renderSections([form], grant('Settings', 'read', 'update'), undefined, dataSource);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(dataSource.update).toHaveBeenCalled());
		cleanup();
		fail(unanswered('update'));
		await waitFor(() =>
			expect(toast.warning).toHaveBeenCalledWith(
				"Studio couldn't confirm whether your changes were saved. Check the record before you save again.",
			)
		);
		logged.mockRestore();
	});

	it("settles a form's save Studio couldn't confirm once the record reads back holding it", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.update).mockImplementation(async () => {
			vi.mocked(dataSource.get).mockResolvedValue({ id: 'default', origin: 'https://b.example' });
			throw unanswered('update');
		});
		renderSections([form], grant('Settings', 'read', 'update'), undefined, dataSource);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(dataSource.get).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(screen.queryByText(/couldn't confirm/)).toBeNull());
		expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
		logged.mockRestore();
	});

	const flush = { label: 'Flush cache', request: { operation: 'cache_flush' } };
	const flushAccess: ExtensionAccess = { ...ruleAccess, operations: ['cache_flush'] };

	it("says Studio couldn't confirm an action ran, never that it failed, and reads the page's tables again", async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockRejectedValue(unanswered('cache_flush'));
		renderSections([section, { type: 'actions', actions: [flush] }], flushAccess, undefined, dataSource);
		await screen.findByRole('button', { name: 'row r1' });
		fireEvent.click(screen.getByRole('button', { name: 'Flush cache' }));
		await waitFor(() =>
			expect(toast.warning).toHaveBeenCalledWith(
				"Studio couldn't confirm whether Flush cache ran. Check whether it took effect before you run it again, "
					+ 'or it may run twice.',
			)
		);
		await waitFor(() => expect(dataSource.list).toHaveBeenCalledTimes(2));
		expect(toast.error).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it('says an action Harper refused failed, once, with its reason', async () => {
		const logged = silenced();
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockRejectedValue(refused('cache_flush', 'The cache is locked'));
		renderSections([{ type: 'actions', actions: [flush] }], flushAccess, undefined, dataSource);
		fireEvent.click(screen.getByRole('button', { name: 'Flush cache' }));
		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('Flush cache failed', { description: 'The cache is locked' })
		);
		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(toast.warning).not.toHaveBeenCalled();
		logged.mockRestore();
	});
});

describe('SectionsContent form refetches', () => {
	const settings: FormSection = {
		...form,
		fields: [...form.fields, { attribute: 'refreshMinutes', label: 'Refresh minutes', input: 'number' }],
	};

	function renderSettings(access = grant('Settings', 'read', 'update')) {
		const dataSource = testDataSource();
		vi.mocked(dataSource.get).mockResolvedValue({ id: 'default', origin: 'https://a.example', refreshMinutes: 60 });
		const queryClient = testQueryClient();
		renderSections([settings], access, undefined, dataSource, queryClient);
		return { dataSource, queryClient };
	}

	/**
	 * One stored record that writes change, read back as Harper projects it: an attribute the record lacks
	 * reads as null (harper resources/Table.ts:9031, forceNulls set at ResourceBridge.ts:773).
	 */
	function projectingStore(initial: ExtensionRecord | undefined) {
		const store = { record: initial };
		const dataSource = testDataSource();
		vi.mocked(dataSource.get).mockImplementation(async (_database, _table, primaryKey, _id, attributes) =>
			store.record
			&& Object.fromEntries([primaryKey, ...attributes].map((name) => [name, store.record?.[name] ?? null]))
		);
		vi.mocked(dataSource.insert).mockImplementation(async (_database, _table, record) => {
			store.record = { ...record };
		});
		vi.mocked(dataSource.update).mockImplementation(async (_database, _table, record) => {
			store.record = { ...store.record, ...record };
		});
		return { store, dataSource };
	}

	const saveButton = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
	const minutes = () => (screen.getByLabelText('Refresh minutes') as HTMLInputElement).value;

	it("reads only the form's key and fields", async () => {
		const { dataSource } = renderSettings();
		await screen.findByDisplayValue('https://a.example');
		expect(dataSource.get).toHaveBeenCalledWith('redirects', 'Settings', 'id', 'default', ['origin', 'refreshMinutes']);
	});

	it('takes a newer record at once while nothing is edited', async () => {
		const { dataSource, queryClient } = renderSettings();
		await screen.findByDisplayValue('https://a.example');
		vi.mocked(dataSource.get).mockResolvedValue({ id: 'default', origin: 'https://c.example', refreshMinutes: 60 });
		await queryClient.refetchQueries();
		expect(await screen.findByDisplayValue('https://c.example')).toBeTruthy();
		expect(screen.queryByRole('status')).toBeNull();
	});

	it("keeps the user's edits when the record changes underneath them, says so, and loads it on request", async () => {
		const { dataSource, queryClient } = renderSettings();
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		vi.mocked(dataSource.get).mockResolvedValue({ id: 'default', origin: 'https://c.example', refreshMinutes: 30 });
		await queryClient.refetchQueries();
		expect((await screen.findByRole('status')).textContent).toContain('This record changed since you opened it.');
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://b.example');
		fireEvent.click(screen.getByRole('button', { name: 'Discard my changes and load it' }));
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://c.example');
		expect((screen.getByLabelText('Refresh minutes') as HTMLInputElement).value).toBe('30');
		expect(screen.queryByRole('status')).toBeNull();
	});

	// Loading the newer values while still judging them against the old read would leave the note up and
	// Save on, and a save would then write the other writer's values back as if they were the user's edits.
	it('takes the newer record as the one the form opened when the user discards with a newer one waiting', async () => {
		const { dataSource, queryClient } = renderSettings();
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		vi.mocked(dataSource.get).mockResolvedValue({ id: 'default', origin: 'https://c.example', refreshMinutes: 30 });
		await queryClient.refetchQueries();
		await screen.findByRole('status');
		fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://c.example');
		expect(minutes()).toBe('30');
		expect(screen.queryByRole('status')).toBeNull();
		expect(saveButton().disabled).toBe(true);
	});

	it('saves only the fields the user changed while a newer record waits, then shows what it stored', async () => {
		const { store, dataSource } = projectingStore({ id: 'default', origin: 'https://a.example', refreshMinutes: 60 });
		const queryClient = testQueryClient();
		renderSections([settings], grant('Settings', 'read', 'update'), undefined, dataSource, queryClient);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		store.record = { ...store.record, refreshMinutes: 30 };
		await queryClient.refetchQueries();
		await screen.findByRole('status');
		fireEvent.click(saveButton());
		await waitFor(() =>
			expect(dataSource.update).toHaveBeenCalledWith('redirects', 'Settings', {
				id: 'default',
				origin: 'https://b.example',
			}, 'id')
		);
		// The read-back holds the user's edit beside the other writer's change, so the form settles on both.
		await waitFor(() => expect(minutes()).toBe('30'));
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://b.example');
		expect(screen.queryByRole('status')).toBeNull();
		expect(saveButton().disabled).toBe(true);
	});

	it.each([
		['succeeds', false],
		['lands without an answer', true],
	])(
		'settles a first save that %s, though a field the user left unset reads back as null',
		async (_case, answerLost) => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const { store, dataSource } = projectingStore(undefined);
			if (answerLost) {
				vi.mocked(dataSource.insert).mockImplementation(async (_database, _table, record) => {
					store.record = { ...record };
					throw unanswered('insert');
				});
			}
			renderSections(
				[{
					...settings,
					fields: [form.fields[0], {
						attribute: 'refreshMinutes',
						label: 'Refresh minutes',
						input: 'number',
						defaultValue: 5,
					}],
				}],
				grant('Settings', 'read', 'insert', 'update'),
				undefined,
				dataSource,
			);
			fireEvent.change(await screen.findByDisplayValue('5'), { target: { value: '10' } });
			fireEvent.click(saveButton());
			await waitFor(() =>
				expect(dataSource.insert).toHaveBeenCalledWith(
					'redirects',
					'Settings',
					{ id: 'default', refreshMinutes: 10 },
					'id',
				)
			);
			await waitFor(() => expect(dataSource.get).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(saveButton().disabled).toBe(true));
			expect(screen.queryByRole('status')).toBeNull();
			expect(screen.queryByText(/couldn't confirm/)).toBeNull();
			expect(minutes()).toBe('10');
			logged.mockRestore();
		},
	);

	it('says a record was removed even when its defaults match the edits', async () => {
		const { store, dataSource } = projectingStore({ id: 'default', origin: 'https://a.example', refreshMinutes: 60 });
		const queryClient = testQueryClient();
		renderSections(
			[{
				...settings,
				fields: [form.fields[0], {
					attribute: 'refreshMinutes',
					label: 'Refresh minutes',
					input: 'number',
					defaultValue: 5,
				}],
			}],
			grant('Settings', 'read', 'insert', 'update'),
			undefined,
			dataSource,
			queryClient,
		);
		fireEvent.change(await screen.findByDisplayValue('60'), { target: { value: '5' } });
		store.record = undefined;
		await queryClient.refetchQueries();
		expect((await screen.findByRole('status')).textContent).toContain('This record was removed since you opened it.');
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://a.example');
	});

	it("promises no save the viewer isn't offered for the record that replaced the one they opened", async () => {
		const removed = projectingStore({ id: 'default', origin: 'https://a.example', refreshMinutes: 60 });
		let queryClient = testQueryClient();
		renderSections([settings], grant('Settings', 'read', 'update'), undefined, removed.dataSource, queryClient);
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		removed.store.record = undefined;
		await queryClient.refetchQueries();
		const gone = await screen.findByRole('status');
		expect(gone.textContent).toContain('This record was removed since you opened it.');
		expect(gone.textContent).not.toContain('Saving');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		cleanup();

		const created = projectingStore(undefined);
		queryClient = testQueryClient();
		renderSections([settings], grant('Settings', 'read', 'insert'), undefined, created.dataSource, queryClient);
		const origin = (await screen.findByLabelText('Origin')) as HTMLInputElement;
		await waitFor(() => expect(origin.disabled).toBe(false));
		fireEvent.change(origin, { target: { value: 'https://b.example' } });
		created.store.record = { id: 'default', origin: 'https://c.example', refreshMinutes: 30 };
		await queryClient.refetchQueries();
		const changed = await screen.findByRole('status');
		expect(changed.textContent).toContain('This record changed since you opened it.');
		expect(changed.textContent).not.toContain('Saving');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it("reads each form on one record by its own fields, so neither shows the other one's projection", async () => {
		const { dataSource } = projectingStore({ id: 'default', origin: 'https://a.example', refreshMinutes: 60 });
		renderSections(
			[
				{ ...form, title: 'General' },
				{ ...settings, title: 'Advanced', fields: [settings.fields[1]] },
			],
			grant('Settings', 'read', 'update'),
			undefined,
			dataSource,
		);
		expect(await screen.findByDisplayValue('https://a.example')).toBeTruthy();
		await waitFor(() => expect(minutes()).toBe('60'));
	});

	it('says when the record was removed underneath the edits, and that saving creates it again', async () => {
		const { dataSource, queryClient } = renderSettings(grant('Settings', 'read', 'insert', 'update'));
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		vi.mocked(dataSource.get).mockResolvedValue(undefined);
		await queryClient.refetchQueries();
		expect((await screen.findByRole('status')).textContent).toContain(
			'This record was removed since you opened it. Saving creates it again from these values.',
		);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(dataSource.insert).toHaveBeenCalledWith('redirects', 'Settings', {
				id: 'default',
				origin: 'https://b.example',
				refreshMinutes: 60,
			}, 'id')
		);
	});

	it('takes a newer record that changed nothing the form shows without a note, keeping the edits', async () => {
		const { dataSource, queryClient } = renderSettings();
		fireEvent.change(await screen.findByDisplayValue('https://a.example'), { target: { value: 'https://b.example' } });
		vi.mocked(dataSource.get).mockResolvedValue({
			id: 'default',
			origin: 'https://a.example',
			refreshMinutes: 60,
			renderedHtml: '<html />',
		});
		await queryClient.refetchQueries();
		await waitFor(() => expect(dataSource.get).toHaveBeenCalledTimes(2));
		expect(screen.queryByRole('status')).toBeNull();
		expect((screen.getByLabelText('Origin') as HTMLInputElement).value).toBe('https://b.example');
	});
});

describe('SectionsContent operation data', () => {
	const access: ExtensionAccess = { ...grant('Rule', 'read'), reads: ['client_summary'] };
	const stat = (label: string, path: string, operation = 'client_summary'): StatsSection['items'][number] => ({
		label,
		value: { kind: 'operation', operation, path },
	});
	const builds: OperationTableSection = {
		type: 'table',
		title: 'Builds',
		source: { operation: 'client_summary', path: 'builds' },
		columns: [{ attribute: 'build', label: 'Build', format: 'code' }, { attribute: 'clients', label: 'Clients' }],
	};

	it('shows each stat from its path in the answer, with one read for every section reading the same request', async () => {
		const dataSource = renderSections([
			{
				type: 'stats',
				items: [
					stat('Live', 'connections.live'),
					stat('Region', 'connections.region'),
					stat('Healthy', 'connections.healthy'),
				],
			},
			builds,
		], access);
		expect(await screen.findByText((2318).toLocaleString())).toBeTruthy();
		expect(screen.getByText('us-east')).toBeTruthy();
		expect(screen.getByText('Yes')).toBeTruthy();
		expect(await screen.findByTestId('b2.build')).toBeTruthy();
		expect(dataSource.readOperation).toHaveBeenCalledTimes(1);
		expect(dataSource.readOperation).toHaveBeenCalledWith({ operation: 'client_summary' });
	});

	it('sends its args beside the operation, and reads each different request once', async () => {
		const dataSource = renderSections([{
			type: 'stats',
			items: [
				{
					label: 'Week',
					value: { kind: 'operation', operation: 'client_summary', args: { days: 7 }, path: 'connections.peak' },
				},
				{
					label: 'Day',
					value: { kind: 'operation', operation: 'client_summary', args: { days: 1 }, path: 'connections.peak' },
				},
			],
		}], access);
		await waitFor(() => expect(screen.getAllByText((2847).toLocaleString())).toHaveLength(2));
		expect(dataSource.readOperation).toHaveBeenCalledTimes(2);
		expect(dataSource.readOperation).toHaveBeenCalledWith({ days: 7, operation: 'client_summary' });
		expect(dataSource.readOperation).toHaveBeenCalledWith({ days: 1, operation: 'client_summary' });
	});

	it('shows a dash saying why for a value the answer lacks or holds as anything but a number or text', async () => {
		renderSections([{
			type: 'stats',
			items: [stat('Peak', 'connections.max'), stat('Nodes', 'connections.nodes')],
		}], access);
		const missing = "The client_summary operation's answer has nothing at connections.max.";
		expect((await screen.findByTitle(missing)).textContent).toBe(`—${missing}`);
		expect(
			screen.getByTitle("The client_summary operation's answer at connections.nodes is neither a number nor text."),
		)
			.toBeTruthy();
	});

	it('shows a dash with the failure for a read that failed, and reports it once, not as a toast', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dataSource = testDataSource();
		vi.mocked(dataSource.readOperation).mockRejectedValue(new Error('client_summary is not a registered operation'));
		renderSections([{ type: 'stats', items: [stat('Live', 'connections.live')] }], access, undefined, dataSource);
		expect(await screen.findByTitle('client_summary is not a registered operation')).toBeTruthy();
		expect(toast.error).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it('shows a failed table read in its place, not as a toast as well', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dataSource = testDataSource();
		vi.mocked(dataSource.list).mockRejectedValue(new Error('Table is locked'));
		vi.mocked(dataSource.count).mockRejectedValue(new Error('Count failed'));
		renderSections(
			[
				section,
				{ type: 'stats', items: [{ label: 'Rules', value: { kind: 'count', database: 'redirects', table: 'Rule' } }] },
			],
			ruleAccess,
			undefined,
			dataSource,
		);
		expect((await screen.findByRole('alert')).textContent).toContain('Table is locked');
		expect(await screen.findByTitle('Count failed')).toBeTruthy();
		expect(toast.error).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it("never sends an operation the page doesn't declare, or one of Harper's own, saying so in their place", async () => {
		const dataSource = renderSections([
			{
				type: 'stats',
				items: [
					stat('Secrets', 'count', 'client_secrets'),
					stat('Rules', 'length', 'search_by_value'),
					stat('Live', 'connections.live'),
				],
			},
			{ ...builds, title: 'Audit', source: { operation: 'client_audit' } },
		], access);
		expect(await screen.findByText((2318).toLocaleString())).toBeTruthy();
		expect(screen.getByTitle('The client_secrets operation is not declared by this page as a read.')).toBeTruthy();
		expect(screen.getByTitle("Search_by_value is one of Harper's own operations, which a section can't read from."))
			.toBeTruthy();
		const note = screen.getByRole('note');
		expect(note.textContent).toContain('Audit');
		expect(note.textContent).toContain('The client_audit operation is not declared by this page as a read.');
		expect(dataSource.readOperation).toHaveBeenCalledTimes(1);
		expect(dataSource.readOperation).toHaveBeenCalledWith({ operation: 'client_summary' });
	});

	it("doesn't send a read the viewer's role can't run, saying so", async () => {
		const reader: LocalRolePermission = { super_user: false };
		const dataSource = renderSections([builds], { optional: { reads: ['client_summary'] } }, reader);
		expect(screen.getByRole('note').textContent).toContain('Your role cannot run client_summary.');
		await Promise.resolve();
		expect(dataSource.readOperation).not.toHaveBeenCalled();
	});

	it("draws a table of the answer's records, read-only, with Refresh reading it again", async () => {
		const dataSource = renderSections([builds], access);
		expect((await screen.findByTestId('b1.build')).textContent).toBe('3.4.1');
		expect(screen.getByTestId('b2.clients').textContent).toBe('96');
		expect(screen.queryByRole('button', { name: /Add/ })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'row b1' }));
		expect(screen.queryByRole('dialog')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(2));
	});

	it('says, in place of the rows, that an answer holding no list of records cannot be shown', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.readOperation).mockResolvedValueOnce({ builds: '<html>Bad gateway</html>' });
		renderSections([builds], access, undefined, dataSource);
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain("Studio couldn't load the client_summary operation's answer");
		expect(alert.textContent).toContain(
			"The client_summary operation's answer at builds isn't a list of records, so Studio can't show it.",
		);
		expect(screen.queryByRole('button', { name: /row/ })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByTestId('b1.build')).toBeTruthy();
	});

	it('draws at most the row limit and says when the answer held more', async () => {
		const dataSource = testDataSource();
		const records = Array.from({ length: 1_001 }, (_, index) => ({ id: `r${index}`, build: `${index}` }));
		vi.mocked(dataSource.readOperation).mockResolvedValue({ builds: records });
		renderSections([builds], access, undefined, dataSource);
		expect(await screen.findByText('First 1,000 rows')).toBeTruthy();
		expect(screen.getAllByRole('button', { name: /^row / })).toHaveLength(1_000);
	});

	describe('refreshing', () => {
		// The parser keeps refreshSeconds at 10 or more; a drawn section takes what it is given.
		const fast = 0.05;
		const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

		it('reads a refreshing section again on its timer, and not while the page is hidden', async () => {
			const dataSource = renderSections([{
				type: 'stats',
				refreshSeconds: fast,
				items: [stat('Live', 'connections.live')],
			}], access);
			await waitFor(() => expect(vi.mocked(dataSource.readOperation).mock.calls.length).toBeGreaterThanOrEqual(3));
			try {
				focusManager.setFocused(false);
				const hidden = vi.mocked(dataSource.readOperation).mock.calls.length;
				await pause(250);
				expect(dataSource.readOperation).toHaveBeenCalledTimes(hidden);
				// Shown again, a read older than the interval is read at once.
				focusManager.setFocused(true);
				await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(hidden + 1));
			} finally {
				focusManager.setFocused(undefined);
			}
		});

		it("re-reads a refreshing section's table rows and counts too", async () => {
			const dataSource = renderSections([
				{ ...section, refreshSeconds: fast },
				{
					type: 'stats',
					refreshSeconds: fast,
					items: [{ label: 'Rules', value: { kind: 'count', database: 'redirects', table: 'Rule' } }],
				},
			], ruleAccess);
			await waitFor(() => {
				expect(vi.mocked(dataSource.list).mock.calls.length).toBeGreaterThanOrEqual(3);
				expect(vi.mocked(dataSource.count).mock.calls.length).toBeGreaterThanOrEqual(3);
			});
		});

		it('marks a stat whose later reads fail as out of date, rather than passing off its last value', async () => {
			const dataSource = testDataSource();
			// Refused, so not retried first: a 5xx is retried, then marked the same way.
			const silenced = vi.spyOn(console, 'error').mockImplementation(() => {});
			vi.mocked(dataSource.readOperation).mockResolvedValueOnce(summary).mockRejectedValue(
				refused('client_summary', 'Bad gateway'),
			);
			vi.mocked(dataSource.count).mockResolvedValueOnce({ count: 42, bound: 'exact' }).mockRejectedValue(
				refused('describe_table', 'Count timed out'),
			);
			renderSections(
				[{
					type: 'stats',
					refreshSeconds: fast,
					items: [
						stat('Live', 'connections.live'),
						{ label: 'Rules', value: { kind: 'count', database: 'redirects', table: 'Rule' } },
					],
				}],
				{ ...access, ...ruleAccess },
				undefined,
				dataSource,
			);
			expect(await screen.findByText((2318).toLocaleString())).toBeTruthy();
			expect(
				await screen.findByText(
					"Out of date: Studio couldn't read it again. Bad gateway",
					{},
					{ timeout: 2_000 },
				),
			).toBeTruthy();
			expect(await screen.findByText("Out of date: Studio couldn't read it again. Count timed out")).toBeTruthy();
			// Still shown, but muted, beside why.
			expect(screen.getByText((2318).toLocaleString()).className).toContain('text-muted-foreground');
			expect(screen.getByText('42').className).toContain('text-muted-foreground');
			expect(toast.error).not.toHaveBeenCalled();
			silenced.mockRestore();
		});

		it('reads a section without refreshSeconds once', async () => {
			const dataSource = renderSections([builds], access);
			await screen.findByTestId('b1.build');
			await pause(150);
			expect(dataSource.readOperation).toHaveBeenCalledTimes(1);
		});
	});
});

describe('SectionsContent charts', () => {
	const access: ExtensionAccess = {
		tables: [{ database: 'insights', table: 'Load', actions: ['read'] }],
		reads: ['client_history'],
	};
	const history = [
		{ time: 3_000, live: 30, ios: 10 },
		{ time: 1_000, live: 10, ios: 4 },
		{ time: 2_000, live: '20', ios: 8 },
	];
	const connections: ChartSection = {
		type: 'chart',
		title: 'Connections',
		source: { operation: 'client_history', path: 'points' },
		x: 'time',
		series: [{ attribute: 'live', label: 'Live' }, { attribute: 'ios', label: 'iOS' }],
	};
	const load: ChartSection = {
		type: 'chart',
		title: 'Load',
		database: 'insights',
		table: 'Load',
		x: 'hour',
		series: [{ attribute: 'peak', label: 'Peak' }],
		format: 'percent',
		unit: ' busy',
	};
	const lastChart = () => charts.drawn.at(-1)!;

	function answering(answer: unknown) {
		const dataSource = testDataSource();
		vi.mocked(dataSource.readOperation).mockResolvedValue(answer);
		return dataSource;
	}

	it("draws an operation's records as lines, oldest first, with a gap for a value that isn't a number", async () => {
		const dataSource = renderSections([connections], access, undefined, answering({ points: history }));
		expect(await screen.findByRole('img', { name: 'Connections: Live, iOS over time' })).toBeTruthy();
		expect(lastChart().kind).toBe('line');
		expect(lastChart().props.data).toEqual({
			series: [
				{
					key: 's0',
					label: 'Live',
					color: NODE_PALETTE[0],
					points: [{ x: 1_000, y: 10 }, { x: 2_000, y: null }, { x: 3_000, y: 30 }],
				},
				{
					key: 's1',
					label: 'iOS',
					color: NODE_PALETTE[1],
					points: [{ x: 1_000, y: 4 }, { x: 2_000, y: 8 }, { x: 3_000, y: 10 }],
				},
			],
		});
		expect(lastChart().props.yAxis).toEqual({ unit: '', formatter: undefined });
		expect(dataSource.readOperation).toHaveBeenCalledWith({ operation: 'client_history' });
		expect(screen.getByRole('heading', { level: 2, name: 'Connections' })).toBeTruthy();
	});

	it('labels the time axis with the date once the points span more than a day', async () => {
		const day = 24 * 60 * 60 * 1000;
		const at = Date.UTC(2026, 11, 8, 10);
		renderSections(
			[connections],
			access,
			undefined,
			answering({ points: [{ time: at, live: 1 }, { time: at + day, live: 2 }] }),
		);
		await screen.findByRole('img');
		const format = lastChart().props.xTickFormatter!;
		expect(format(at)).not.toBe(format(at + day));
	});

	it('draws the last of the records sharing a time, saying how many it left out', async () => {
		renderSections(
			[connections],
			access,
			undefined,
			answering({ points: [...history, { time: 1_000, live: 11, ios: 5 }] }),
		);
		expect(await screen.findByText('1 record shares its time with a later one, so only the later is drawn.'))
			.toBeTruthy();
		expect(lastChart().props.data.series[0].points[0]).toEqual({ x: 1_000, y: 11 });
	});

	it('stacks the series when asked to', async () => {
		renderSections([{ ...connections, style: 'stacked-area' }], access, undefined, answering({ points: history }));
		await screen.findByRole('img');
		expect(lastChart().kind).toBe('stacked-area');
	});

	it("charts a declared table's rows, reading only the key, the time and the series, in the format asked for", async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.list).mockResolvedValue({
			records: [{ id: 'a', hour: '2026-12-08T10:00:00Z', peak: 0.5 }],
			truncated: true,
		});
		renderSections([load], access, undefined, dataSource);
		await screen.findByRole('img', { name: 'Load: Peak over time' });
		expect(dataSource.list).toHaveBeenCalledWith('insights', 'Load', 'id', ['id', 'hour', 'peak']);
		expect(lastChart().props.data).toEqual({
			series: [{
				key: 's0',
				label: 'Peak',
				color: NODE_PALETTE[0],
				points: [{ x: Date.UTC(2026, 11, 8, 10), y: 0.5 }],
			}],
		});
		expect(lastChart().props.yAxis).toEqual({ unit: ' busy', formatter: 'percent' });
		expect(screen.getByText('First 1,000 rows')).toBeTruthy();
		// Written out, since a badge's tooltip reaches neither touch nor keys.
		expect(screen.getByText(/so this chart may not reach the latest, or may be a sample across time\.$/)).toBeTruthy();
	});

	it('says how many records it left out for having no time it can read', async () => {
		renderSections(
			[connections],
			access,
			undefined,
			answering({ points: [...history, { live: 1 }, { time: 'soon', live: 2 }] }),
		);
		expect(await screen.findByText("2 records have no time Studio can read, so they aren't drawn.")).toBeTruthy();
	});

	it('says when an answer held more points than it draws', async () => {
		const points = Array.from({ length: 1_001 }, (_, index) => ({ time: index, live: index }));
		renderSections([connections], access, undefined, answering({ points }));
		expect(await screen.findByText('Latest 1,000 points')).toBeTruthy();
		expect(screen.getByText(/so this chart shows the latest 1,000\.$/)).toBeTruthy();
	});

	it('says there is nothing to draw rather than drawing empty axes', async () => {
		renderSections([connections], access, undefined, answering({ points: [] }));
		expect((await screen.findByRole('status')).textContent).toBe('There are no points to draw yet.');
		expect(charts.drawn).toEqual([]);
	});

	it('shows an answer holding no list of records as an error in its place', async () => {
		renderSections([connections], access, undefined, answering({ points: 'Bad gateway' }));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain("Studio couldn't load the client_history operation's answer");
		expect(alert.textContent).toContain("isn't a list of records");
		expect(charts.drawn).toEqual([]);
	});

	it("never reads points its page doesn't declare, saying so in its place", async () => {
		const dataSource = renderSections([
			{ ...connections, source: { operation: 'client_secrets' } },
			{ ...load, table: 'Secret' },
		], access);
		const [operation, table] = screen.getAllByRole('note');
		expect(operation.textContent).toContain('The client_secrets operation is not declared by this page as a read.');
		expect(table.textContent).toContain("It reads insights.Secret, which this page doesn't declare.");
		await Promise.resolve();
		expect(dataSource.readOperation).not.toHaveBeenCalled();
		expect(dataSource.list).not.toHaveBeenCalled();
	});

	it.each<[NonNullable<ChartSection['format']>, string | undefined]>([
		['number', undefined],
		['count', 'count-si'],
		['percent', 'percent'],
		['bytes', 'bytes-si'],
		['duration', 'ms'],
	])('writes the %s format on the axis with the Status tab formatter %s', async (format, formatter) => {
		renderSections([{ ...connections, format, unit: ' x' }], access, undefined, answering({ points: history }));
		await screen.findByRole('img');
		expect(lastChart().props.yAxis).toEqual({ unit: ' x', formatter });
	});

	it('reads its points again on its refresh timer', async () => {
		// Only the interval is faked, so the waits below still run.
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		try {
			const dataSource = renderSections(
				[{ ...connections, refreshSeconds: 30 }],
				access,
				undefined,
				answering({ points: history }),
			);
			await screen.findByRole('img');
			expect(dataSource.readOperation).toHaveBeenCalledTimes(1);
			vi.advanceTimersByTime(29_000);
			expect(dataSource.readOperation).toHaveBeenCalledTimes(1);
			vi.advanceTimersByTime(1_000);
			await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(2));
			vi.advanceTimersByTime(30_000);
			await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(3));
		} finally {
			vi.useRealTimers();
		}
	});

	it('reads its points again on Refresh', async () => {
		const dataSource = renderSections([connections], access, undefined, answering({ points: history }));
		await screen.findByRole('img');
		fireEvent.click(screen.getByRole('button', { name: 'Refresh Connections' }));
		await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(2));
	});
});

describe('SectionsContent markdown and code', () => {
	const access: ExtensionAccess = { reads: ['client_setup'] };
	const fromOperation: CodeSection = {
		type: 'code',
		title: 'Report from a client',
		language: 'TypeScript',
		source: { operation: 'client_setup', args: { tls: true }, path: 'snippet' },
	};

	it('draws Markdown under its title, with links opened safely', async () => {
		renderSections([{
			type: 'markdown',
			title: 'Connecting a client',
			body: 'Read the [docs](https://example.com/docs), not [this](javascript:alert(1)).',
		}]);
		expect(screen.getByRole('heading', { level: 2, name: 'Connecting a client' })).toBeTruthy();
		expect((await screen.findAllByRole('link')).map((link) => link.getAttribute('href'))).toEqual([
			'https://example.com/docs',
		]);
	});

	it('shows written code under its title, language and description, and copies it', () => {
		renderSections([{
			type: 'code',
			title: 'Turn on reporting',
			language: 'YAML',
			description: 'Add this to config.yaml.',
			code: 'client-insights:\n  retainDays: 30',
		}]);
		expect(screen.getByRole('heading', { level: 2, name: 'Turn on reporting' })).toBeTruthy();
		expect(screen.getByText('YAML')).toBeTruthy();
		expect(screen.getByText('Add this to config.yaml.')).toBeTruthy();
		expect(document.querySelector('pre')?.textContent).toBe('client-insights:\n  retainDays: 30');
		fireEvent.click(screen.getByRole('button', { name: 'Copy Turn on reporting' }));
		expect(copyText).toHaveBeenCalledWith('client-insights:\n  retainDays: 30');
	});

	it('names each copy button apart: by title, else language, and a fenced block by its section and place', async () => {
		renderSections([
			{ type: 'code', language: 'shell', code: 'npm start' },
			{ type: 'markdown', title: 'Setup', body: '```sh\nnpm install\n```' },
		]);
		fireEvent.click(screen.getByRole('button', { name: 'Copy shell' }));
		expect(copyText).toHaveBeenLastCalledWith('npm start');
		fireEvent.click(await screen.findByRole('button', { name: 'Copy Setup, code block 1 (sh)' }));
		expect(copyText).toHaveBeenLastCalledWith('npm install');
	});

	it('shows and copies the text an operation answers with, as text', async () => {
		const dataSource = testDataSource();
		const snippet = "await fetch('https://cluster.example.com/Report/');\n<script>alert(1)</script>";
		vi.mocked(dataSource.readOperation).mockResolvedValue({ snippet: `${snippet}\n\n` });
		renderSections([fromOperation], access, undefined, dataSource);
		await waitFor(() => expect(document.querySelector('pre')?.textContent).toBe(snippet));
		expect(document.querySelector('script')).toBeNull();
		expect(dataSource.readOperation).toHaveBeenCalledWith({ tls: true, operation: 'client_setup' });
		fireEvent.click(screen.getByRole('button', { name: 'Copy Report from a client' }));
		expect(copyText).toHaveBeenCalledWith(snippet);
	});

	it("shows an answer that isn't text as an error in its place", async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.readOperation).mockResolvedValue({ snippet: { code: 'x' } });
		renderSections([fromOperation], access, undefined, dataSource);
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain("Studio couldn't load the client_setup operation's answer");
		expect(alert.textContent).toContain("The client_setup operation's answer at snippet isn't text");
		expect(document.querySelector('pre')).toBeNull();
	});

	it("never reads code from an operation its page doesn't declare", async () => {
		const dataSource = renderSections([fromOperation], { reads: ['client_other'] });
		expect(screen.getByRole('note').textContent).toContain(
			'The client_setup operation is not declared by this page as a read.',
		);
		await Promise.resolve();
		expect(dataSource.readOperation).not.toHaveBeenCalled();
	});
});

describe('SectionsContent action inputs and results', () => {
	const access: ExtensionAccess = { operations: ['cache_purge', 'cdn_rules'] };
	const purge: ExtensionAction = {
		label: 'Purge by tag',
		requires: ['action-io'],
		variant: 'destructive',
		confirm: 'Pages with this tag render again on their next request.',
		request: { operation: 'cache_purge', scope: 'tag' },
		inputs: [
			{ attribute: 'tag', label: 'Tag', input: 'text', required: true },
			{ attribute: 'limit', label: 'Limit', input: 'number', defaultValue: 100 },
		],
		result: { kind: 'table', path: 'purged', columns: [{ attribute: 'url', label: 'URL' }] },
	};

	function open(action: ExtensionAction, dataSource = testDataSource()) {
		renderSections([{ type: 'actions', actions: [action] }], access, undefined, dataSource);
		fireEvent.click(screen.getByRole('button', { name: action.label }));
		return screen.getByRole('dialog');
	}
	const request = () => JSON.parse(screen.getByLabelText('Request').textContent!);
	const submit = (dialog: HTMLElement, label: string) =>
		fireEvent.click(within(dialog).getByRole('button', { name: label }));

	it('asks for its inputs before sending, previewing the request as they change', () => {
		const dataSource = testDataSource();
		const dialog = open(purge, dataSource);
		expect(dialog.textContent).toContain('Pages with this tag render again on their next request.');
		expect(dialog.textContent).toContain('Studio will send the cache_purge operation:');
		expect(request()).toEqual({ limit: 100, operation: 'cache_purge', scope: 'tag' });
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		fireEvent.change(within(dialog).getByLabelText(/Limit/), { target: { value: '' } });
		expect(request()).toEqual({ tag: 'product', operation: 'cache_purge', scope: 'tag' });
		expect(dataSource.send).not.toHaveBeenCalled();
	});

	it("won't send until a required input is filled", async () => {
		const dataSource = testDataSource();
		const dialog = open(purge, dataSource);
		submit(dialog, 'Purge by tag');
		expect((await within(dialog).findByRole('alert')).textContent).toBe('Tag is required.');
		expect(dataSource.send).not.toHaveBeenCalled();
	});

	it("won't send a url or number input its browser check would refuse, saying why in place", async () => {
		const dataSource = testDataSource();
		const dialog = open({
			...purge,
			inputs: [
				{ attribute: 'origin', label: 'Origin', input: 'url' },
				{ attribute: 'limit', label: 'Limit', input: 'number' },
			],
		}, dataSource);
		fireEvent.change(within(dialog).getByLabelText('Origin'), { target: { value: 'shop.example.com' } });
		submit(dialog, 'Purge by tag');
		expect((await within(dialog).findByRole('alert')).textContent).toBe(
			'Origin needs a full address, such as https://example.com.',
		);
		fireEvent.change(within(dialog).getByLabelText('Origin'), { target: { value: 'https://shop.example.com' } });
		// What a browser reports for "12abc" in a number input, whose value it reads as empty.
		const limit = within(dialog).getByLabelText('Limit') as HTMLInputElement;
		Object.defineProperty(limit, 'validity', { configurable: true, value: { valid: false, badInput: true } });
		submit(dialog, 'Purge by tag');
		expect((await within(dialog).findByRole('alert')).textContent).toBe('Limit needs a number.');
		expect(dataSource.send).not.toHaveBeenCalled();
		Reflect.deleteProperty(limit, 'validity');
		submit(dialog, 'Purge by tag');
		await waitFor(() =>
			expect(dataSource.send).toHaveBeenCalledWith({
				operation: 'cache_purge',
				scope: 'tag',
				origin: 'https://shop.example.com',
			})
		);
	});

	it("sends a fraction typed into a number input, as Studio's forms do", async () => {
		const dataSource = testDataSource();
		const dialog = open({ ...purge, inputs: [{ attribute: 'limit', label: 'Limit', input: 'number' }] }, dataSource);
		fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '1.5' } });
		submit(dialog, 'Purge by tag');
		await waitFor(() =>
			expect(dataSource.send).toHaveBeenCalledWith({ operation: 'cache_purge', scope: 'tag', limit: 1.5 })
		);
		expect(within(dialog).queryByRole('alert')).toBeNull();
	});

	it('sends on Enter in an input, unless the action asks first, which takes a click and says so', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ purged: [] });
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		expect(within(dialog).queryByText('Press Purge by tag to run it.')).toBeNull();
		fireEvent.keyDown(within(dialog).getByLabelText(/Tag/), { key: 'Enter' });
		expect(dataSource.send).not.toHaveBeenCalled();
		expect(within(dialog).getByText('Press Purge by tag to run it.')).toBeTruthy();
		cleanup();
		const lookup = open({ ...purge, label: 'Look up', variant: 'default', confirm: undefined }, dataSource);
		fireEvent.change(within(lookup).getByLabelText(/Tag/), { target: { value: 'product' } });
		fireEvent.keyDown(within(lookup).getByLabelText(/Tag/), { key: 'Enter' });
		await waitFor(() => expect(dataSource.send).toHaveBeenCalledTimes(1));
	});

	it('says a result arrived to a screen reader', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ purged: [] });
		const dialog = open(purge, dataSource);
		const status = within(dialog).getAllByRole('status').find((element) => element.classList.contains('sr-only'))!;
		expect(status.textContent).toBe('');
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		submit(dialog, 'Purge by tag');
		await waitFor(() => expect(status.textContent).toBe('Purge by tag finished.'));
	});

	it("shows the result before what the page shows is read again, and doesn't reread the rest of the cluster", async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ purged: [{ id: 'p1', url: '/shoes' }] });
		const queryClient = testQueryClient();
		const elsewhere = vi.fn(async () => 'config');
		function Elsewhere() {
			useQuery({ queryKey: [dataSource.id, 'studio-configuration'], queryFn: elsewhere });
			return null;
		}
		render(
			<QueryClientProvider client={queryClient}>
				<Elsewhere />
				<SectionsContent
					sections={[
						{
							type: 'stats',
							items: [{
								label: 'Live',
								value: { kind: 'operation', operation: 'client_summary', path: 'connections.live' },
							}],
						},
						{ type: 'actions', actions: [purge] },
					]}
					dataSource={dataSource}
					permission={{ super_user: true }}
					access={{ ...access, reads: ['client_summary'] }}
				/>
			</QueryClientProvider>,
		);
		await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(elsewhere).toHaveBeenCalledTimes(1));
		// The page's read again never answers, and the result shows anyway.
		vi.mocked(dataSource.readOperation).mockReturnValue(new Promise(() => {}));
		fireEvent.click(screen.getByRole('button', { name: 'Purge by tag' }));
		const dialog = screen.getByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		submit(dialog, 'Purge by tag');
		expect(await within(dialog).findByRole('region', { name: 'Purge by tag result' })).toBeTruthy();
		await waitFor(() => expect(dataSource.readOperation).toHaveBeenCalledTimes(2));
		expect(elsewhere).toHaveBeenCalledTimes(1);
		expect(queryClient.getQueryState([dataSource.id, 'studio-configuration'])?.isInvalidated).toBe(true);
	});

	it('keeps a request running when the dialog closes, shows it running when reopened, and never sends it twice', async () => {
		const dataSource = testDataSource();
		let answer!: (value: unknown) => void;
		vi.mocked(dataSource.send).mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		submit(dialog, 'Purge by tag');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		fireEvent.click(screen.getByRole('button', { name: 'Purge by tag' }));
		const reopened = screen.getByRole('dialog');
		expect((within(reopened).getByLabelText(/Tag/) as HTMLInputElement).value).toBe('product');
		expect((within(reopened).getByRole('button', { name: 'Purge by tag' }) as HTMLButtonElement).disabled).toBe(true);
		submit(reopened, 'Purge by tag');
		answer({ purged: [{ id: 'p1', url: '/shoes' }] });
		const result = await within(reopened).findByRole('region', { name: 'Purge by tag result' });
		expect(within(result).getByTestId('p1.url').textContent).toBe('/shoes');
		expect(dataSource.send).toHaveBeenCalledTimes(1);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('reports a request that settles after the dialog closed, with its result a click away', async () => {
		const dataSource = testDataSource();
		let answer!: (value: unknown) => void;
		vi.mocked(dataSource.send).mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		submit(dialog, 'Purge by tag');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		answer({ purged: [{ id: 'p1', url: '/shoes' }] });
		await waitFor(() =>
			expect(toast.success).toHaveBeenCalledWith('Purge by tag finished', {
				action: { label: 'Show result', onClick: expect.any(Function) },
			})
		);
		const [, options] = vi.mocked(toast.success).mock.calls[0] as unknown as [
			string,
			{ action: { onClick: () => void } },
		];
		act(() => options.action.onClick());
		const result = await screen.findByRole('region', { name: 'Purge by tag result' });
		expect(within(result).getByTestId('p1.url').textContent).toBe('/shoes');
	});

	it('reports a failure that comes after the dialog closed as a toast', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const dataSource = testDataSource();
		let fail!: (error: unknown) => void;
		vi.mocked(dataSource.send).mockReturnValue(new Promise((_, reject) => (fail = reject)));
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		submit(dialog, 'Purge by tag');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		fail(refused('cache_purge', 'Tag not found'));
		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('Purge by tag failed', {
				description: expect.stringContaining('Tag not found'),
			})
		);
		logged.mockRestore();
	});

	it('sends exactly what it previewed, then shows the answer as a read-only table, staying open', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ purged: [{ id: 'p1', url: '/shoes' }, { id: 'p2', url: '/hats' }] });
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		const previewed = request();
		submit(dialog, 'Purge by tag');
		const result = await within(dialog).findByRole('region', { name: 'Purge by tag result' });
		expect(dataSource.send).toHaveBeenCalledWith(previewed);
		expect(within(result).getByTestId('p1.url').textContent).toBe('/shoes');
		expect(within(result).getByTestId('p2.url').textContent).toBe('/hats');
		expect(screen.getByRole('dialog')).toBe(dialog);
		expect(toast.success).not.toHaveBeenCalled();
		expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
	});

	it('shows a JSON result as text, and copies it', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ rules: [{ path: '/<script>' }] });
		const dialog = open({
			label: 'Generate rules',
			requires: ['action-io'],
			request: { operation: 'cdn_rules' },
			result: { kind: 'json', path: 'rules' },
		}, dataSource);
		submit(dialog, 'Generate rules');
		const result = await within(dialog).findByRole('region', { name: 'Generate rules result' });
		const json = JSON.stringify([{ path: '/<script>' }], null, 2);
		expect(result.querySelector('pre')?.textContent).toBe(json);
		expect(document.querySelector('script')).toBeNull();
		fireEvent.click(within(result).getByRole('button', { name: 'Copy Generate rules result' }));
		expect(copyText).toHaveBeenCalledWith(json);
	});

	it('shows a code result under its language', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ snippet: 'curl https://cluster.example.com\n' });
		const dialog = open({
			label: 'Make a snippet',
			requires: ['action-io'],
			request: { operation: 'cdn_rules' },
			result: { kind: 'code', path: 'snippet', language: 'shell' },
		}, dataSource);
		submit(dialog, 'Make a snippet');
		const result = await within(dialog).findByRole('region', { name: 'Make a snippet result' });
		expect(result.textContent).toContain('shell');
		expect(result.querySelector('pre')?.textContent).toBe('curl https://cluster.example.com');
	});

	it('saves a download only when asked, as a file Studio never opens', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue({ csv: 'url,hits\n/a,3\n' });
		const dialog = open({
			label: 'Export',
			requires: ['action-io'],
			request: { operation: 'cdn_rules' },
			result: { kind: 'download', path: 'csv', filename: 'hits.csv' },
		}, dataSource);
		submit(dialog, 'Export');
		const save = await within(dialog).findByRole('button', { name: 'Download hits.csv' });
		expect(within(dialog).getByText('14 bytes')).toBeTruthy();
		expect(downloads.saved).toEqual([]);
		fireEvent.click(save);
		expect(downloads.saved).toHaveLength(1);
		expect(downloads.saved[0].filename).toBe('hits.csv');
		expect(downloads.saved[0].blob.type).toBe('application/octet-stream');
		expect(await downloads.saved[0].blob.text()).toBe('url,hits\n/a,3\n');
	});

	it("says the action ran when Studio can't show what it answered", async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockResolvedValue('<html>Bad gateway</html>');
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		submit(dialog, 'Purge by tag');
		const status = await within(dialog).findByText(/Purge by tag ran, but Studio can't show what it answered\./);
		expect(status.textContent).toContain("isn't a list of records");
		// Said once, by the dialog's own live region, not again by the note.
		expect(within(dialog).getAllByRole('status').map((element) => element.textContent)).toEqual([
			'Purge by tag finished.',
		]);
	});

	it('shows a failure in the dialog, keeping the inputs to try again', async () => {
		const dataSource = testDataSource();
		vi.mocked(dataSource.send).mockRejectedValue(new Error('Tag not found'));
		const dialog = open(purge, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'nope' } });
		submit(dialog, 'Purge by tag');
		expect((await within(dialog).findByRole('alert')).textContent).toContain('Tag not found');
		expect((within(dialog).getByLabelText(/Tag/) as HTMLInputElement).value).toBe('nope');
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('closes an action with inputs but no result once it succeeds, saying so', async () => {
		const dataSource = testDataSource();
		const dialog = open({
			label: 'Warm',
			requires: ['action-io'],
			request: { operation: 'cache_purge' },
			inputs: [{ attribute: 'url', label: 'URL', input: 'url' }],
			successMessage: 'Warming started',
		}, dataSource);
		fireEvent.change(within(dialog).getByLabelText(/URL/), { target: { value: 'https://a.example/x' } });
		submit(dialog, 'Warm');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(dataSource.send).toHaveBeenCalledWith({ url: 'https://a.example/x', operation: 'cache_purge' });
		expect(toast.success).toHaveBeenCalledWith('Warming started');
	});

	it('starts again from the defaults each time it opens', () => {
		const dialog = open(purge);
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		fireEvent.click(screen.getByRole('button', { name: 'Purge by tag' }));
		expect(request()).toEqual({ limit: 100, operation: 'cache_purge', scope: 'tag' });
	});

	it("isn't offered to a page that doesn't declare its request", () => {
		renderSections([{ type: 'actions', actions: [purge] }], { operations: ['cdn_rules'] });
		expect((screen.getByRole('button', { name: 'Purge by tag' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("isn't offered to a role without the grant its page lists as optional, saying why", () => {
		renderSections(
			[{ type: 'actions', actions: [purge] }],
			{ optional: { operations: ['cache_purge'] } },
			{ super_user: false },
		);
		const button = screen.getByRole('button', { name: 'Purge by tag' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(
			'Your role cannot run cache_purge.',
		);
	});

	it('disables its button, saying why, once the filled-in request is one the page may not send', () => {
		// The parser refuses an input named for an envelope key; built here, the dialog still holds the line.
		const dataSource = testDataSource();
		const dialog = open({
			...purge,
			inputs: [{ attribute: 'impersonate', label: 'As user', input: 'text' }],
		}, dataSource);
		const send = () => within(dialog).getByRole('button', { name: 'Purge by tag' }) as HTMLButtonElement;
		expect(send().disabled).toBe(false);
		fireEvent.change(within(dialog).getByLabelText(/As user/), { target: { value: 'admin' } });
		expect(send().disabled).toBe(true);
		expect(dialog.textContent).toMatch(/impersonate/);
		submit(dialog, 'Purge by tag');
		expect(dataSource.send).not.toHaveBeenCalled();
	});
});
