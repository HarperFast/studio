/** @vitest-environment jsdom */
import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { logKey } from './mergeReadLogs';
import { useLogViewport } from './useLogViewport';
const entry = (message: string): ReadLogItem => ({
	level: 'info',
	timestamp: '2026-11-20T12:00:00Z',
	node: '',
	thread: 'main/0',
	tags: [],
	message,
});
const defaults = {
	queryKey: 'one',
	expandedKeys: new Set<string>(),
	reversed: false,
	node: '*',
	thread: '*',
	loading: false,
};
afterEach(cleanup);
it('keeps arrivals visible while retaining the original reading context in a bounded buffer', () => {
	const original = [entry('a'), entry('b')];
	const { result, rerender } = renderHook(({ incoming }) => useLogViewport({ ...defaults, incoming }), {
		initialProps: { incoming: original },
	});
	act(() => result.current.onInspect());
	rerender({ incoming: [entry('c'), original[0]] });
	expect(result.current.skipsEntries).toBe(false);
	rerender({ incoming: [entry('c'), entry('d')] });
	expect(result.current.skipsEntries).toBe(true);
	expect(result.current.logs.map(log => log.message)).toEqual(['c', 'd', 'a', 'b']);
	expect(result.current.logs.find(log => log.message === 'a')).toBe(original[0]);
	rerender({ incoming: [entry('e'), entry('f')] });
	expect(result.current.logs.map(log => log.message)).toEqual(['e', 'f', 'a', 'b']);
	act(() => result.current.jumpToLatest());
	expect(result.current.logs.map(log => log.message)).toEqual(['e', 'f']);
	expect(result.current.skipsEntries).toBe(false);
});
it('keeps expanded records through buffer eviction and Jump until they are closed', () => {
	const original = entry('expanded');
	const latest = entry('latest');
	const { result, rerender } = renderHook(props => useLogViewport({ ...defaults, ...props }), {
		initialProps: { incoming: [original], expandedKeys: new Set([logKey(original)]) },
	});
	act(() => result.current.onInspect());
	rerender({ incoming: [latest], expandedKeys: new Set([logKey(original)]) });
	act(() => result.current.jumpToLatest());
	expect(result.current.logs).toContain(original);
	expect(result.current.logs).toContain(latest);
	act(() => result.current.onInspect());
	expect(result.current.skipsEntries).toBe(true);
	rerender({ incoming: [latest], expandedKeys: new Set() });
	expect(result.current.logs).toEqual([latest]);
	expect(result.current.skipsEntries).toBe(false);
});
it("doesn't take the line Harper adds for a node that never answered for a skipped one", () => {
	const real = entry('real');
	const older = { ...entry('older'), timestamp: '2026-11-20T11:59:00Z' };
	// Harper stamps it afresh on every read, and gives it no thread.
	const failure = (second: number) => ({
		...entry('Error retrieving logs: timeout'),
		thread: undefined as unknown as string,
		timestamp: `2026-11-20T12:00:0${second}Z`,
	});
	const first = failure(1);
	const { result, rerender } = renderHook(props => useLogViewport({ ...defaults, ...props }), {
		initialProps: { incoming: [first, real, older], expandedKeys: new Set([logKey(first)]) },
	});
	act(() => result.current.onInspect());
	rerender({ incoming: [failure(2), real], expandedKeys: new Set([logKey(first)]) });
	expect(result.current.logs).toHaveLength(4);
	expect(result.current.skipsEntries).toBe(false);
	act(() => result.current.jumpToLatest());
	expect(result.current.logs).toHaveLength(3);
	expect(result.current.skipsEntries).toBe(false);
	rerender({ incoming: [failure(3), entry('later')], expandedKeys: new Set([logKey(real)]) });
	expect(result.current.skipsEntries).toBe(true);
});
it('releases retained data on query and facet changes', () => {
	const original = entry('old');
	const other = { ...entry('other'), node: 'node-b' };
	const { result, rerender } = renderHook(props => useLogViewport({ ...defaults, ...props }), {
		initialProps: { incoming: [original], queryKey: 'one', node: '*' },
	});
	act(() => result.current.onInspect());
	rerender({ incoming: [other], queryKey: 'two', node: '*' });
	expect(result.current.logs).toEqual([other]);
	act(() => result.current.onInspect());
	rerender({ incoming: [entry('new')], queryKey: 'two', node: 'node-a' });
	expect(result.current.logs).toHaveLength(1);
	expect(result.current.displayedLogs).toHaveLength(0);
});
it('continues receiving results after an inspection gesture during loading or an empty view', () => {
	const { result, rerender } = renderHook(props => useLogViewport({ ...defaults, ...props }), {
		initialProps: { incoming: [] as ReadLogItem[], loading: true },
	});
	act(() => result.current.onInspect());
	rerender({ incoming: [entry('loaded')], loading: false });
	expect(result.current.logs.map(log => log.message)).toEqual(['loaded']);
});
