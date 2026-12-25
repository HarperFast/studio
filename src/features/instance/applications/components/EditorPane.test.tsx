/** @vitest-environment jsdom */
import type { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { queryErrorHandler } from '@/react-query/queryClient';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentActions } from './ContentActions';
import { EditorPane } from './EditorPane';

const state = vi.hoisted(() => ({
	canReadLog: true,
	openedPath: 'orders/resources.js' as string | undefined,
	entityId: 'entity-1',
	entityType: 'instance' as 'cluster' | 'instance',
	direct: true,
	post: vi.fn(),
	stream: vi.fn(),
	toastError: vi.fn(),
}));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: (operation: string) => operation === 'read_log' && state.canReadLog,
}));
vi.mock('@/features/instance/applications/hooks/useEditorView', () => ({
	useEditorView: () => ({ openedEntry: state.openedPath ? { path: state.openedPath } : undefined }),
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({
		entityId: state.entityId,
		entityType: state.entityType,
		instanceClient: { post: state.post },
	}),
}));
vi.mock('@/features/auth/store/authStore', () => ({ authStore: { isDirectConnection: () => state.direct } }));
vi.mock('@/integrations/api/instance/status/streamReadLog', () => ({ streamReadLog: state.stream }));
vi.mock('sonner', () => ({ toast: { error: state.toastError } }));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
	Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
		<a href={to} {...props}>{children}</a>
	),
}));
vi.mock('./ContentViewer', () => ({ ContentViewer: () => <textarea aria-label="Editor" /> }));
vi.mock('./ContentActions', () => ({
	ContentActions: ({ logs }: ComponentProps<typeof ContentActions>) =>
		logs ? <button type="button" ref={logs.buttonRef} onClick={logs.toggle}>Logs</button> : null,
}));

const line = (message: string, extra: Partial<ReadLogItem> = {}): ReadLogItem => ({
	level: 'warn',
	timestamp: '2026-12-24T21:00:01.123Z',
	node: '',
	thread: 'http/2',
	tags: [],
	message,
	...extra,
});
let client: QueryClient;
function renderPane() {
	client = new QueryClient({ queryCache: new QueryCache({ onError: queryErrorHandler }) });
	const pane = () => (
		<QueryClientProvider client={client}>
			<EditorPane
				sidebarRef={() => undefined}
				isResizingSidebar={false}
				toggledSidebar={false}
				toggleSidebar={() => {}}
			/>
		</QueryClientProvider>
	);
	const { container, rerender } = render(pane());
	return {
		editor: container.querySelector<HTMLElement>('.applications-content')!,
		rerender: () => rerender(pane()),
	};
}
const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Logs' }));
const panel = () => screen.queryByRole('region', { name: 'Logs' });
const reads = () => state.post.mock.calls.map(([, body]) => body);
const rows = () =>
	[...panel()!.querySelectorAll('[data-log-toggle]')]
		.map(button => button.closest('tr')!.lastElementChild!.textContent)
		.sort();

beforeAll(() => {
	Element.prototype.scrollTo = vi.fn();
	Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	localStorage.clear();
	Object.assign(state, {
		canReadLog: true,
		openedPath: 'orders/resources.js',
		entityId: 'entity-1',
		entityType: 'instance',
		direct: true,
	});
	state.post.mockReset().mockResolvedValue({ data: [line('order 1182 took 2.4 s')] });
	state.stream.mockReset().mockReturnValue(new Promise(() => {}));
	state.toastError.mockReset();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	cleanup();
	client.clear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('EditorPane log panel', () => {
	it('starts closed, asks Harper for nothing, and leaves the editor the whole pane', async () => {
		const { editor } = renderPane();
		await act(() => vi.advanceTimersByTimeAsync(20_000));

		expect(panel()).toBeNull();
		expect(state.post).not.toHaveBeenCalled();
		expect(state.stream).not.toHaveBeenCalled();
		expect(editor.className).toContain(' bottom-(--notification-banner-height)');
		expect(editor.className).not.toContain('--app-log-panel-height');
	});

	it('reads once opened, makes room above itself, and stops for good when closed', async () => {
		const { editor } = renderPane();
		toggle();
		expect(await screen.findByText('order 1182 took 2.4 s')).toBeTruthy();
		expect(editor.className).toContain('bottom-[calc(var(--notification-banner-height)+var(--app-log-panel-height))]');
		expect(editor.style.getPropertyValue('--app-log-panel-height')).toBe('280px');
		const signal: AbortSignal = state.stream.mock.lastCall![0].signal;
		expect(signal.aborted).toBe(false);

		const logsButton = screen.getByRole('button', { name: 'Logs' });
		const focus = vi.spyOn(logsButton, 'focus');
		fireEvent.click(screen.getByRole('button', { name: 'Close logs' }));
		expect(panel()).toBeNull();
		expect(document.activeElement).toBe(logsButton);
		// The button scrolls away with a README, so a plain focus would take the reader back to the top.
		expect(focus).toHaveBeenCalledWith({ preventScroll: true });
		expect(signal.aborted).toBe(true);
		const read = reads().length;
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect(reads()).toHaveLength(read);
		expect(editor.className).not.toContain('--app-log-panel-height');
	});

	it('leaves the editor its toolbar in a very short window', () => {
		vi.stubGlobal('innerHeight', 300);
		const { editor } = renderPane();
		toggle();
		// 172 of the 300 pixels are below the page's header and navigation.
		expect(editor.style.getPropertyValue('--app-log-panel-height')).toBe('92px');
	});

	it('remembers whether it was open', async () => {
		renderPane();
		toggle();
		await screen.findByText('order 1182 took 2.4 s');
		cleanup();
		renderPane();
		expect(panel()).toBeTruthy();
		toggle();
		cleanup();
		renderPane();
		expect(panel()).toBeNull();
	});

	it('ignores a stored value that is not a yes or no', () => {
		localStorage.setItem('ApplicationsLogPanelOpen', '"yes"');
		renderPane();
		expect(panel()).toBeNull();
	});

	it('is not offered to a session that may not read the log, even one that left it open', () => {
		localStorage.setItem('ApplicationsLogPanelOpen', 'true');
		state.canReadLog = false;
		renderPane();
		expect(screen.queryByRole('button', { name: 'Logs' })).toBeNull();
		expect(panel()).toBeNull();
		expect(state.post).not.toHaveBeenCalled();
	});

	it.each([['nothing is open', undefined], ['the New Application page is open', 'newApplication']])(
		'is not shown while %s',
		(_, openedPath) => {
			localStorage.setItem('ApplicationsLogPanelOpen', 'true');
			state.openedPath = openedPath;
			renderPane();
			expect(panel()).toBeNull();
			expect(state.post).not.toHaveBeenCalled();
		},
	);

	it("leaves someone's place in the editor alone when it opens and when lines arrive", async () => {
		renderPane();
		toggle();
		const editor = screen.getByLabelText('Editor');
		editor.focus();
		await screen.findByText('order 1182 took 2.4 s');
		act(() => state.stream.mock.lastCall![0].onEntry(line('order 1183', { timestamp: '2026-12-24T21:00:02.000Z' })));
		await screen.findByText('order 1183');
		expect(document.activeElement).toBe(editor);
	});
});

describe('what the log panel covers', () => {
	it("streams a directly connected instance's own log, and still reads the line the stream holds back", async () => {
		renderPane();
		toggle();
		expect(await screen.findByText('The whole instance, not only this application')).toBeTruthy();
		await screen.findByText('order 1182 took 2.4 s');
		expect(state.stream.mock.lastCall![0]).toMatchObject({ replicated: false });
		expect(screen.queryByRole('columnheader', { name: 'Node' })).toBeNull();

		state.post.mockResolvedValue({ data: [line('the newest line'), line('order 1182 took 2.4 s')] });
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(await screen.findByText('the newest line')).toBeTruthy();
		expect(reads().every(body => body.replicated === false)).toBe(true);
	});

	it('says how often it updates when the connection cannot stream', async () => {
		state.direct = false;
		renderPane();
		toggle();
		expect(await screen.findByText('The whole instance, not only this application · Updates every 5 seconds'))
			.toBeTruthy();
		await screen.findByText('order 1182 took 2.4 s');
		expect(state.stream).not.toHaveBeenCalled();
		const read = reads().length;
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(reads()).toHaveLength(read + 1);
	});

	it("reads every node of a cluster and names each line's, rather than streaming one node's", async () => {
		state.entityType = 'cluster';
		state.post.mockResolvedValue({ data: [line('from a', { node: 'node-a' }), line('from b', { node: 'node-b' })] });
		renderPane();
		toggle();
		expect(
			await screen.findByText('Every instance in this cluster, not only this application · Updates every 5 seconds'),
		).toBeTruthy();
		expect(await screen.findByText('node-a')).toBeTruthy();
		expect(screen.getByText('node-b')).toBeTruthy();
		expect(state.stream).not.toHaveBeenCalled();
		expect(reads().every(body => body.replicated === true)).toBe(true);
	});

	it('says lines may be missing before the latest, also once back at the latest with one kept open', async () => {
		state.direct = false;
		renderPane();
		toggle();
		fireEvent.click(await screen.findByRole('button', { name: 'Expand log 1' }));
		expect(screen.queryByText(/may be missing/)).toBeNull();

		const scroller = document.querySelector<HTMLElement>('[data-slot="table-container"]')!;
		scroller.scrollTo = (options => {
			scroller.scrollTop = (options as ScrollToOptions).top!;
		}) as typeof scroller.scrollTo;
		scroller.scrollTop = 40;
		fireEvent.scroll(scroller);
		state.post.mockResolvedValue({ data: [line('much later', { timestamp: '2026-12-24T22:00:00.000Z' })] });
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(await screen.findByText('Some lines before the latest may be missing.')).toBeTruthy();
		expect(screen.getByText('The whole instance, not only this application · Updates every 5 seconds')).toBeTruthy();
		expect(screen.getByLabelText('Full log message').textContent).toBe('order 1182 took 2.4 s');

		fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull());
		expect(screen.getByText('much later')).toBeTruthy();
		// At the latest line nothing can be scrolled out from under a notice, so the panel's header says it.
		const notice = screen.getByText(/may be missing/);
		expect(notice.textContent).toBe('Some lines before the latest may be missing · Updates every 5 seconds');
		expect(notice.contains(screen.getByRole('heading', { name: 'Logs' }))).toBe(false);
		expect(notice.parentElement!.contains(screen.getByRole('heading', { name: 'Logs' }))).toBe(true);
	});

	it("sizes its own columns to a phone's width, whatever the Logs page's are", async () => {
		localStorage.setItem('LogsColumnSizing', '{"message":900}');
		renderPane();
		toggle();
		await screen.findByText('order 1182 took 2.4 s');
		const widths = [...document.querySelectorAll('col')].map(column => column.getAttribute('style'));
		expect(widths).toHaveLength(4);
		expect(widths[2]).toContain('60px');
		expect(document.querySelector<HTMLElement>('table')!.style.width).toBe('max(100%, 368px)');
	});

	it('asks for one level at a time and links to the Logs page', async () => {
		renderPane();
		toggle();
		await screen.findByText('order 1182 took 2.4 s');
		expect(reads().at(-1).level).toBeUndefined();
		state.post.mockResolvedValue({ data: [] });
		fireEvent.change(screen.getByRole('combobox', { name: 'Level' }), { target: { value: 'error' } });
		expect(await screen.findByText(/The latest lines have nothing at the Error level/)).toBeTruthy();
		expect(reads().at(-1).level).toBe('error');
		expect(screen.getByRole('link', { name: 'Open Logs page' }).getAttribute('href')).toBe('/org-1/clu-1/logs');
	});

	it('lets go of an expanded line from the stream when the level changes, and does not reopen it', async () => {
		state.post.mockResolvedValue({ data: [] });
		renderPane();
		toggle();
		await screen.findByText(/The log is empty/);
		act(() => state.stream.mock.lastCall![0].onEntry(line('order 1182 took 2.4 s')));
		fireEvent.click(await screen.findByRole('button', { name: 'Expand log 1' }));
		expect(screen.getByLabelText('Full log message').textContent).toBe('order 1182 took 2.4 s');
		const level = screen.getByRole('combobox', { name: 'Level' });
		fireEvent.change(level, { target: { value: 'error' } });
		expect(await screen.findByText(/The latest lines have nothing at the Error level/)).toBeTruthy();
		expect(screen.queryByText('order 1182 took 2.4 s')).toBeNull();
		expect(screen.queryByText(/may be missing/)).toBeNull();
		state.post.mockResolvedValue({ data: [line('order 1182 took 2.4 s')] });
		fireEvent.change(level, { target: { value: 'undefined' } });
		expect(await screen.findByRole('button', { name: 'Expand log 1' })).toBeTruthy();
	});

	it("lets go of an expanded line when it moves to another instance's log", async () => {
		state.post.mockResolvedValue({ data: [] });
		const { rerender } = renderPane();
		toggle();
		await screen.findByText(/The log is empty/);
		act(() => state.stream.mock.lastCall![0].onEntry(line('from the first instance')));
		fireEvent.click(await screen.findByRole('button', { name: 'Expand log 1' }));
		state.entityId = 'entity-2';
		state.post.mockResolvedValue({ data: [line('from the second instance')] });
		rerender();
		expect(await screen.findByText('from the second instance')).toBeTruthy();
		expect(screen.queryByText('from the first instance')).toBeNull();
	});

	it('drops the lines of a stream that ended once the reads no longer reach back to them, and not before', async () => {
		state.post.mockResolvedValue({ data: [] });
		let end: (error: Error) => void = () => {};
		state.stream.mockReturnValue(new Promise((_, reject) => end = reject));
		renderPane();
		toggle();
		await screen.findByText(/The log is empty/);
		act(() => {
			state.stream.mock.lastCall![0].onEntry(line('shutting down', { timestamp: '2026-12-24T21:00:00.500Z' }));
			state.stream.mock.lastCall![0].onEntry(line('last words before the restart'));
		});
		await screen.findByText('last words before the restart');

		state.post.mockRejectedValue(new Error('restarting'));
		await act(async () => end(new Error('connection closed')));
		expect(await screen.findByText(/Updates every 5 seconds/)).toBeTruthy();
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(screen.getByText('last words before the restart')).toBeTruthy();

		const earlier = line('one before', { timestamp: '2026-12-24T21:00:00.000Z' });
		state.post.mockResolvedValue({ data: [earlier] });
		await act(() => vi.advanceTimersByTimeAsync(15_000));
		expect(await screen.findByText('one before')).toBeTruthy();
		expect(screen.getByText('last words before the restart')).toBeTruthy();

		const backUp = line('back up', { timestamp: '2026-12-24T21:05:00.000Z' });
		state.post.mockResolvedValue({ data: [backUp, line('last words before the restart')] });
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(await screen.findByText('back up')).toBeTruthy();
		expect(screen.getByText('shutting down')).toBeTruthy();

		state.post.mockResolvedValue({ data: [line('open again', { timestamp: '2026-12-24T21:06:00.000Z' }), backUp] });
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(await screen.findByText('open again')).toBeTruthy();
		expect(screen.queryByText('last words before the restart')).toBeNull();
	});

	it("doesn't leave an ended stream's errors up as the latest when the reads have none", async () => {
		let end: (error: Error) => void = () => {};
		state.stream.mockReturnValue(new Promise((_, reject) => end = reject));
		state.post.mockResolvedValue({ data: [] });
		renderPane();
		toggle();
		fireEvent.change(await screen.findByRole('combobox', { name: 'Level' }), { target: { value: 'error' } });
		await screen.findByText(/The latest lines have nothing at the Error level/);
		act(() => state.stream.mock.lastCall![0].onEntry(line('card service refused', { level: 'error' })));
		await screen.findByText('card service refused');

		await act(async () => end(new Error('connection closed')));
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(await screen.findByText(/The latest lines have nothing at the Error level/)).toBeTruthy();
		expect(screen.queryByText('card service refused')).toBeNull();
	});

	it("doesn't lose the last error to a read that was under way when the stream ended", async () => {
		let end: (error: Error) => void = () => {};
		let answer: (response: { data: ReadLogItem[] }) => void = () => {};
		state.stream.mockReturnValue(new Promise((_, reject) => end = reject));
		state.post.mockResolvedValue({ data: [] });
		renderPane();
		toggle();
		fireEvent.change(await screen.findByRole('combobox', { name: 'Level' }), { target: { value: 'error' } });
		await screen.findByText(/The latest lines have nothing at the Error level/);
		state.post.mockReturnValue(new Promise(resolve => answer = resolve));
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		act(() => state.stream.mock.lastCall![0].onEntry(line('out of memory', { level: 'error' })));
		await screen.findByText('out of memory');

		state.post.mockRejectedValue(new Error('restarting'));
		await act(async () => end(new Error('connection closed')));
		await act(async () => answer({ data: [] }));
		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(screen.getByText('Could not refresh the logs. The newest lines may be missing.')).toBeTruthy();
		expect(screen.getByText('out of memory')).toBeTruthy();
	});

	it('shows the line the stream holds back when the one before it differs only in its indentation', async () => {
		state.post.mockResolvedValue({ data: [line('}'), line('  }')] });
		renderPane();
		toggle();
		await waitFor(() => expect(rows()).toEqual(['  }', '}']));
		act(() => state.stream.mock.lastCall![0].onEntry(line('  }')));
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(rows()).toEqual(['  }', '}']);
	});

	it('reports a failed read in the panel, not in a toast every 5 seconds, and holds it while the next read runs', async () => {
		state.direct = false;
		state.post.mockImplementation(() => new Promise((_, reject) => setTimeout(reject, 2_000, new Error('offline'))));
		renderPane();
		toggle();
		await act(() => vi.advanceTimersByTimeAsync(2_000));
		const alert = await screen.findByRole('alert');
		const read = reads().length;
		await act(() => vi.advanceTimersByTimeAsync(6_000));
		expect(reads()).toHaveLength(read + 1);
		expect(client.getQueryCache().getAll()[0].state.error).toBeNull();
		expect(screen.getByRole('alert')).toBe(alert);
		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(state.toastError).not.toHaveBeenCalled();

		state.post.mockResolvedValue({ data: [line('back again')] });
		fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
		expect(await screen.findByText('back again')).toBeTruthy();
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

		state.post.mockRejectedValue(new Error('offline'));
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		expect(await screen.findByText('Could not refresh the logs. The newest lines may be missing.')).toBeTruthy();
		expect(screen.getByText('back again')).toBeTruthy();
	});
});
