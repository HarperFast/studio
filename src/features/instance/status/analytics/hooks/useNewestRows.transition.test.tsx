/** @vitest-environment jsdom */
// Window rows keep the previous window's data while a narrower one loads.
// Switching from 7 d at 1 h to 1 h at 1 min, the rows still
// on screen are 1 h buckets that folded 60 rows each; read as the new window's,
// they would fetch raw rows the new window never needed.
import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsDataPoint, TimeRange } from '../types/analytics';
import { useNewestRows } from './useNewestRows';

const MIN = 60_000;
const HOUR = 60 * MIN;
const END = 1_000 * HOUR;

const FOLDED: AnalyticsDataPoint[] = [{ id: END - HOUR, time: END - HOUR, node: 'n1', bucketRows: 60 }];
const RAW: AnalyticsDataPoint[] = [{ id: END - MIN + 7, time: END - MIN + 7, node: 'n1' }];
const NEWEST: AnalyticsDataPoint[] = [{ id: END - MIN, time: END - MIN, node: 'n1', size: 1 }];
const LATER: AnalyticsDataPoint[] = [{ id: END, time: END, node: 'n1', size: 2 }];

interface Props {
	window: TimeRange;
	bucketMs: number;
	windowRows: AnalyticsDataPoint[];
	windowRowsSettled: boolean;
	windowRowsFailed?: boolean;
}

function setup(initial: Props) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const post = vi.fn(async () => ({ data: NEWEST }));
	const instanceParams: InstanceClientIdConfig & InstanceTypeConfig = {
		instanceClient: { post } as never,
		entityId: 'inst-A' as never,
		entityType: 'instance',
	};
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const hook = renderHook(
		(props: Props) => useNewestRows({ metric: 'table-size', instanceParams, windowRowsFailed: false, ...props }),
		{ wrapper, initialProps: initial },
	);
	return { post, client, ...hook };
}

const sevenDays: Props = {
	window: { startTime: END - 7 * 24 * HOUR, endTime: END },
	bucketMs: HOUR,
	windowRows: FOLDED,
	windowRowsSettled: true,
};
const oneHour = { window: { startTime: END - HOUR, endTime: END }, bucketMs: MIN };

describe('useNewestRows across a change of resolution', () => {
	it('asks for nothing while the new window still shows the old one’s rows, then follows the new rows', async () => {
		const { post, result, rerender } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));
		expect(post).toHaveBeenCalledTimes(1);
		const before = result.current;

		rerender({ ...oneHour, windowRows: FOLDED, windowRowsSettled: false });
		expect(result.current).toBe(before);

		rerender({ ...oneHour, windowRows: RAW, windowRowsSettled: true });
		expect(result.current).toMatchObject({ rows: null, isLoading: false });
		expect(post).toHaveBeenCalledTimes(1);
	});

	it('waits for the new window’s own newest rows instead of showing the old ones', async () => {
		const { post, result, rerender } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));

		const day = { window: { startTime: END - 24 * HOUR, endTime: END }, bucketMs: 10 * MIN };
		let resolve: (rows: AnalyticsDataPoint[]) => void = () => {};
		post.mockImplementationOnce(() => new Promise((r) => (resolve = (rows) => r({ data: rows }))));
		rerender({ ...day, windowRows: [{ ...FOLDED[0], id: END - 10 * MIN, bucketRows: 10 }], windowRowsSettled: true });
		expect(result.current).toMatchObject({ rows: null, isLoading: true });

		resolve(NEWEST);
		await waitFor(() => expect(result.current).toMatchObject({ rows: NEWEST, isLoading: false }));
		expect(post).toHaveBeenCalledTimes(2);
	});

	/** A pending POST the test settles by hand. */
	function deferPost(post: ReturnType<typeof setup>['post']) {
		let resolve: (rows: AnalyticsDataPoint[]) => void = () => {};
		post.mockImplementationOnce(() => new Promise((r) => (resolve = (rows) => r({ data: rows }))));
		return (rows: AnalyticsDataPoint[]) => resolve(rows);
	}
	const slid = { ...sevenDays, window: { startTime: sevenDays.window.startTime + MIN, endTime: END + MIN } };

	it('keeps the last reading through a refresh whose raw rows land before the window', async () => {
		const { post, result, rerender } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));
		const before = result.current;
		const resolve = deferPost(post);

		rerender({ ...slid, windowRowsSettled: false });
		resolve(LATER);
		await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
		await new Promise((r) => setTimeout(r, 0));
		rerender({ ...slid, windowRowsSettled: false });
		expect(result.current).toBe(before);

		rerender({ ...slid, windowRowsSettled: true });
		expect(result.current).toMatchObject({ rows: LATER, isLoading: false });
	});

	it('keeps the last reading through a refresh whose window lands before the raw rows', async () => {
		const { post, result, rerender } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));
		const before = result.current;
		const resolve = deferPost(post);

		rerender({ ...slid, windowRowsSettled: true });
		expect(result.current).toBe(before);

		resolve(LATER);
		await waitFor(() => expect(result.current).toMatchObject({ rows: LATER, isLoading: false }));
	});

	it('loads rather than reuse the old raw rows after a round trip through a finer resolution', async () => {
		const { post, result, rerender } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));
		rerender({ ...oneHour, windowRows: RAW, windowRowsSettled: true });
		expect(result.current).toMatchObject({ rows: null, isLoading: false });

		const resolve = deferPost(post);
		rerender({ ...slid, windowRowsSettled: true });
		expect(result.current).toMatchObject({ rows: null, isLoading: true });

		resolve(LATER);
		await waitFor(() => expect(result.current).toMatchObject({ rows: LATER, isLoading: false }));
	});

	it('loads, rather than show the newest bucket, when a refresh first finds folded rows', async () => {
		const { post, result, rerender } = setup({ ...sevenDays, windowRows: RAW });
		expect(result.current).toMatchObject({ rows: null, isLoading: false });

		const resolve = deferPost(post);
		rerender({ ...slid, windowRowsSettled: true });
		expect(result.current).toMatchObject({ rows: null, isLoading: true });
		resolve(LATER);
		await waitFor(() => expect(result.current).toMatchObject({ rows: LATER, isLoading: false }));
	});

	it('loads rather than show a reading from a range on another day', async () => {
		const { post, result, rerender } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));
		const resolve = deferPost(post);

		const weekBefore = { startTime: sevenDays.window.startTime - 7 * 24 * HOUR, endTime: sevenDays.window.startTime };
		rerender({ ...sevenDays, window: weekBefore });
		expect(result.current).toMatchObject({ rows: null, isLoading: true });

		resolve(LATER);
		await waitFor(() => expect(result.current).toMatchObject({ rows: LATER, isLoading: false }));
	});

	it.each([HOUR, MIN])('leaves the error of a window that failed to load on screen (%i ms buckets)', (bucketMs) => {
		const { result, rerender } = setup(sevenDays);
		expect(result.current.isLoading).toBe(true);
		const dayBefore = { startTime: sevenDays.window.startTime - 24 * HOUR, endTime: sevenDays.window.startTime };
		rerender({ window: dayBefore, bucketMs, windowRows: [], windowRowsSettled: false, windowRowsFailed: true });
		expect(result.current).toMatchObject({ rows: null, isLoading: false });
	});

	it('marks the raw read optional, so its failure neither toasts nor reports', async () => {
		const { client, result } = setup(sevenDays);
		await waitFor(() => expect(result.current.rows).toEqual(NEWEST));
		const raw = client.getQueryCache().getAll().filter((query) => query.queryKey[5] === null);
		expect(raw.map((query) => query.meta)).toEqual([{ quietErrors: true }]);
	});
});
