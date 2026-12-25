/** @vitest-environment jsdom */
import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_LOG_FILTERS } from '../logView';
import { useInstanceLogs, UseInstanceLogsParams } from './useInstanceLogs';
const state = vi.hoisted(() => ({ supportsSSE: false, stream: vi.fn() }));
vi.mock('./useSupportsLogSSE', () => ({ useSupportsLogSSE: () => state.supportsSSE }));
vi.mock('@/integrations/api/instance/status/streamReadLog', () => ({ streamReadLog: state.stream }));
afterEach(() => {
	cleanup();
	state.supportsSSE = false;
});

it("keeps an ended stream's lines for a caller that doesn't read beside it, whose Live switch can resume it", async () => {
	state.supportsSSE = true;
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const streamed: ReadLogItem = {
		level: 'info',
		message: 'streamed',
		node: '',
		thread: 'main/0',
		timestamp: '2026-11-19T21:00:00Z',
		tags: [],
	};
	let end = () => {};
	state.stream.mockImplementation(({ onEntry }) => {
		onEntry(streamed);
		return new Promise<void>(resolve => end = resolve);
	});
	const later = { ...streamed, message: 'later', timestamp: '2026-11-19T21:05:00Z' };
	const params = {
		entityId: 'ended',
		entityType: 'instance',
		instanceClient: { post: vi.fn().mockResolvedValueOnce({ data: [] }).mockResolvedValue({ data: [later] }) },
	} as unknown as UseInstanceLogsParams['params'];
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(
		() => useInstanceLogs({ params, live: true, replicated: false, logFilters: DEFAULT_LOG_FILTERS }),
		{ wrapper },
	);
	await waitFor(() => expect(result.current).toMatchObject({ transport: 'streaming', isLoading: false }));
	await act(async () => end());
	expect(result.current.transport).toBe('polling');
	expect(params.instanceClient.post).toHaveBeenCalledTimes(1);
	await act(() => result.current.refetch());
	await waitFor(() => expect(result.current.logs).toContainEqual(later));
	expect(result.current.logs).toEqual([later, streamed]);
	client.clear();
});

it('keeps the newest line when Live is turned on and the one before it differs only in its indentation', async () => {
	state.supportsSSE = true;
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const inner: ReadLogItem = {
		level: 'info',
		message: '  }',
		node: '',
		thread: 'main/0',
		timestamp: '2026-11-19T21:00:00Z',
		tags: [],
	};
	const read = [{ ...inner, message: '}' }, inner];
	state.stream.mockImplementation(({ onEntry }) => {
		onEntry({ ...inner });
		return new Promise(() => {});
	});
	const params = {
		entityId: 'indented',
		entityType: 'instance',
		instanceClient: { post: vi.fn().mockResolvedValue({ data: read }) },
	} as unknown as UseInstanceLogsParams['params'];
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const { result, rerender } = renderHook(
		({ live }) => useInstanceLogs({ params, live, replicated: false, logFilters: DEFAULT_LOG_FILTERS }),
		{ wrapper, initialProps: { live: false } },
	);
	const texts = () => result.current.logs.map(({ message }) => message).sort();
	await waitFor(() => expect(texts()).toEqual(['  }', '}']));
	const before = result.current.logs;
	rerender({ live: true });
	await waitFor(() => expect(result.current.logs).not.toBe(before));
	expect(texts()).toEqual(['  }', '}']);
	client.clear();
});
it('preserves repeat occurrences on initial load and polling without leaking between entities', async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const a: ReadLogItem = {
		level: 'info',
		message: 'same event',
		node: '',
		thread: 'main/0',
		timestamp: '2026-11-19T21:00:00Z',
		tags: [],
	};
	const post = vi.fn().mockResolvedValue({ data: [a, { ...a }] });
	const params = {
		entityId: 'a',
		entityType: 'cluster',
		instanceClient: { post },
	} as unknown as UseInstanceLogsParams['params'];
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const { result, rerender } = renderHook(
		({ params, live }) => useInstanceLogs({ params, live, replicated: true, logFilters: DEFAULT_LOG_FILTERS }),
		{ wrapper, initialProps: { params, live: false } },
	);
	await waitFor(() => expect(result.current.logs).toHaveLength(2));
	rerender({ params, live: true });
	expect(result.current.logs).toEqual([a, a]);
	expect(result.current.transport).toBe('polling');
	const other = { ...a, message: 'other entity' };
	post.mockResolvedValue({ data: [other] });
	rerender({ params: { ...params, entityId: 'b' }, live: false });
	await waitFor(() => expect(result.current.logs).toEqual([other]));
	expect(post.mock.lastCall?.[1]).toMatchObject({ operation: 'read_log', replicated: true });
	client.clear();
});

it('retains malformed timestamps on latest and relative views instead of silently discarding diagnostics', async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const base: ReadLogItem = {
		level: 'info',
		message: 'recent',
		node: '',
		thread: 'main/0',
		timestamp: new Date().toISOString(),
		tags: [],
	};
	const invalid = { ...base, message: 'malformed timestamp', timestamp: 'not-a-date' };
	const expired = { ...base, message: 'expired', timestamp: new Date(Date.now() - 3600000).toISOString() };
	const params = {
		entityId: 'timestamps',
		entityType: 'instance',
		instanceClient: { post: vi.fn().mockResolvedValue({ data: [base, invalid, expired] }) },
	} as unknown as UseInstanceLogsParams['params'];
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const { result, rerender } = renderHook(
		({ filters }) => useInstanceLogs({ params, live: false, replicated: false, logFilters: filters }),
		{ wrapper, initialProps: { filters: DEFAULT_LOG_FILTERS } },
	);
	await waitFor(() => expect(result.current.logs).toContainEqual(invalid));
	expect(result.current.logs).toContainEqual(expired);
	rerender({ filters: { ...DEFAULT_LOG_FILTERS, relative_minutes: '15' } });
	await waitFor(() => expect(result.current.logs).toContainEqual(invalid));
	expect(result.current.logs).toContainEqual(base);
	expect(result.current.logs).not.toContainEqual(expired);
	client.clear();
});

it('reapplies the relative cutoff after a refresh returns an unchanged tail', async () => {
	const start = Date.now();
	const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const entry: ReadLogItem = {
		level: 'info',
		timestamp: new Date(start).toISOString(),
		message: 'ages out',
		node: '',
		thread: 'main/0',
		tags: [],
	};
	const params = {
		entityId: 'cutoff',
		entityType: 'instance',
		instanceClient: { post: vi.fn().mockResolvedValue({ data: [entry] }) },
	} as unknown as UseInstanceLogsParams['params'];
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	try {
		const { result } = renderHook(
			() =>
				useInstanceLogs({
					params,
					live: false,
					replicated: false,
					logFilters: { ...DEFAULT_LOG_FILTERS, relative_minutes: '15' },
				}),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.logs).toHaveLength(1));
		const previous = result.current.logs;
		clock.mockReturnValue(start + 1);
		await act(async () => {
			await result.current.refetch();
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		expect(result.current.logs).toBe(previous);
		clock.mockReturnValue(start + 16 * 60000);
		await act(async () => {
			await result.current.refetch();
		});
		await waitFor(() => expect(result.current.logs).toHaveLength(0));
	} finally {
		client.clear();
		clock.mockRestore();
	}
});
