/** @vitest-environment jsdom */
import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { getRawAnalyticsQueryOptions } from '@/integrations/api/instance/status/getAnalytics';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsProvider } from '../../context/AnalyticsContext';
import { useAnalyticsRecords } from '../../hooks/useAnalyticsRecords';
import { KpiSparkline } from './KpiSparkline';
import { KpiStrip } from './KpiStrip';
import { KpiTile } from './KpiTile';
import { KPI_TILES } from './kpiTiles';

// Window under test: [240s, 360s], so the previous window is [120s, 240s]
// and the label math yields "2m".
const START = 240_000;
const END = 360_000;
const BUCKET = 60_000;

const durationTile = KPI_TILES.find((t) => t.id === 'p95-duration')!;

interface PostBody {
	metric: string;
	start_time: number;
	end_time: number;
	bucket_ms?: number;
}

function makeInstanceParams(
	handler: (body: PostBody) => unknown[] | Promise<unknown[]>,
): InstanceClientIdConfig & InstanceTypeConfig {
	const post = vi.fn(async (_url: string, body: PostBody) => ({ data: await handler(body) }));
	return {
		instanceClient: { post } as never,
		entityId: 'inst-A' as never,
		entityType: 'instance',
	};
}

function makeWrapper(
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig,
	window: { startTime: number; endTime: number; bucketMs: number } = {
		startTime: START,
		endTime: END,
		bucketMs: BUCKET,
	},
): {
	Wrapper: ({ children }: { children: ReactNode }) => ReactNode;
	client: QueryClient;
} {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const Wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>
			<AnalyticsProvider
				value={{
					timeRange: { startTime: window.startTime, endTime: window.endTime },
					bucketMs: window.bucketMs,
					instanceParams,
				}}
			>
				{children}
			</AnalyticsProvider>
		</QueryClientProvider>
	);
	return { Wrapper, client };
}

const CUR_ROWS = [
	{ time: 300_000, node: 'n1', period: 60_000, path: '/a', count: 100, p95: 10 },
	{ time: 360_000, node: 'n1', period: 60_000, path: '/a', count: 100, p95: 20 },
];
const PREV_ROWS = [
	{ time: 180_000, node: 'n1', period: 60_000, path: '/a', count: 100, p95: 10 },
];

/** Current window → CUR_ROWS, previous window → PREV_ROWS. */
function twoWindowHandler(body: PostBody): unknown[] {
	return body.start_time === START ? CUR_ROWS : PREV_ROWS;
}

describe('KpiTile', () => {
	it('renders the latest-bucket value and the delta vs the previous window', async () => {
		const params = makeInstanceParams(twoWindowHandler);
		const { Wrapper } = makeWrapper(params);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		// Latest bucket p95 = 20 → "20 ms"; window means 15 vs 10 → +50%.
		await waitFor(() => expect(screen.getByText('20 ms')).toBeTruthy());
		expect(screen.getByLabelText('up +50.0% vs previous 2m')).toBeTruthy();
		expect(screen.getByText('+50.0%')).toBeTruthy();
	});

	it('groups the digits of a large delta off a near-zero baseline', async () => {
		const params = makeInstanceParams((body) =>
			body.start_time === START ? CUR_ROWS : PREV_ROWS.map((r) => ({ ...r, p95: 0.01 }))
		);
		const { Wrapper } = makeWrapper(params);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('+149,900%')).toBeTruthy());
	});

	it('shows an em-dash and no delta when data is absent', async () => {
		const params = makeInstanceParams(() => []);
		const { Wrapper } = makeWrapper(params);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('—')).toBeTruthy());
		expect(screen.queryByText(/vs prev/)).toBeNull();
	});

	it('shows the value but no delta when only the previous window is empty', async () => {
		const params = makeInstanceParams((body) => (body.start_time === START ? CUR_ROWS : []));
		const { Wrapper } = makeWrapper(params);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('20 ms')).toBeTruthy());
		expect(screen.queryByText(/vs prev/)).toBeNull();
	});

	it('renders a labeled loading skeleton while the current window is in flight', () => {
		const params = makeInstanceParams(() => new Promise<unknown[]>(() => {}));
		const { Wrapper } = makeWrapper(params);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		const status = screen.getByRole('status');
		expect(status.getAttribute('aria-label')).toBe(`Loading ${durationTile.label}`);
	});

	it("keys the current window on the panels' query-key convention and the previous window on a shifted copy", async () => {
		const params = makeInstanceParams(twoWindowHandler);
		const { Wrapper, client } = makeWrapper(params);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });
		await waitFor(() => expect(screen.getByText('20 ms')).toBeTruthy());

		// Queries that fetched: the newest-rows query (useNewestRows) is also in
		// the cache, disabled, because these rows are not bucketed.
		const keys = client.getQueryCache().getAll()
			.filter((q) => q.state.dataUpdateCount > 0)
			.map((q) => JSON.stringify(q.queryKey));
		// Exactly what MetricPanel's useAnalyticsRecords would key for this
		// metric + window — byte-identical, so react-query dedupes the POST.
		const panelKey = JSON.stringify(
			getRawAnalyticsQueryOptions({
				metric: durationTile.metric,
				startTime: START,
				endTime: END,
				instanceParams: params,
				bucketMs: BUCKET,
			}).queryKey,
		);
		const previousKey = JSON.stringify(
			getRawAnalyticsQueryOptions({
				metric: durationTile.metric,
				startTime: START - (END - START),
				endTime: START,
				instanceParams: params,
				bucketMs: BUCKET,
			}).queryKey,
		);
		expect(keys).toContain(panelKey);
		expect(keys).toContain(previousKey);
		expect(panelKey).not.toBe(previousKey);
		expect(keys).toHaveLength(2);
	});

	it('dedupes the current-window POST with a mounted panel hook — one extra POST total', async () => {
		const params = makeInstanceParams(twoWindowHandler);
		const { Wrapper } = makeWrapper(params);

		// Stand-in for MetricPanel's fetch: same metric/window/bucket args
		// (requiredFields does not participate in the query key).
		function PanelProbe() {
			useAnalyticsRecords({
				metric: durationTile.metric,
				startTime: START,
				endTime: END,
				instanceParams: params,
				bucketMs: BUCKET,
				requiredFields: ['p95'],
			});
			return null;
		}

		render(
			<>
				<PanelProbe />
				<KpiTile def={durationTile} />
			</>,
			{ wrapper: Wrapper },
		);
		await waitFor(() => expect(screen.getByText('20 ms')).toBeTruthy());

		const post = params.instanceClient.post as unknown as ReturnType<typeof vi.fn>;
		const bodies = post.mock.calls.map((c) => c[1] as PostBody);
		// One POST for the shared current window, one for the previous window.
		expect(bodies.filter((b) => b.start_time === START && b.end_time === END)).toHaveLength(1);
		expect(bodies).toHaveLength(2);
	});

	it('holds the last settled delta while a window slide is in flight (placeholder phase)', async () => {
		// Slide one bucket forward: current [300s, 420s], quantized previous
		// [180s, 300s]. The new previous settles immediately while the new
		// current stays gated — the exact phase where pairing placeholder
		// current data (old window) with fresh previous data flips the delta
		// through a bogus near-zero reading.
		const START2 = START + BUCKET;
		const END2 = END + BUCKET;
		const CUR2_ROWS = [
			{ time: 360_000, node: 'n1', period: 60_000, path: '/a', count: 100, p95: 20 },
			{ time: 420_000, node: 'n1', period: 60_000, path: '/a', count: 100, p95: 40 },
		];
		// Mean 15 — equal to the old current window's mean, so a mismatched
		// pair would compute a flat +0.0% delta.
		const PREV2_ROWS = [
			{ time: 240_000, node: 'n1', period: 60_000, path: '/a', count: 100, p95: 15 },
		];
		let releaseCurrent!: () => void;
		const currentGate = new Promise<void>((resolve) => {
			releaseCurrent = resolve;
		});
		const params = makeInstanceParams(async (body) => {
			if (body.end_time === END2) {
				await currentGate;
				return CUR2_ROWS;
			}
			if (body.end_time === START2) { return PREV2_ROWS; }
			return twoWindowHandler(body);
		});
		const { client } = makeWrapper(params);
		const tile = (start: number, end: number) => (
			<QueryClientProvider client={client}>
				<AnalyticsProvider
					value={{ timeRange: { startTime: start, endTime: end }, bucketMs: BUCKET, instanceParams: params }}
				>
					<KpiTile def={durationTile} />
				</AnalyticsProvider>
			</QueryClientProvider>
		);
		const { rerender } = render(tile(START, END));
		await waitFor(() => expect(screen.getByText('+50.0%')).toBeTruthy());

		rerender(tile(START2, END2));
		// Wait until the new previous window has settled; the current window
		// is still placeholder data from the old window.
		const prev2Key = getRawAnalyticsQueryOptions({
			metric: durationTile.metric,
			startTime: START2 - (END - START),
			endTime: START2,
			instanceParams: params,
			bucketMs: BUCKET,
		}).queryKey;
		await waitFor(() => expect(client.getQueryState(prev2Key)?.status).toBe('success'));
		// Held delta from the last settled pair — not the mismatched +0.0%.
		expect(screen.getByText('+50.0%')).toBeTruthy();
		expect(screen.queryByText('+0.0%')).toBeNull();

		releaseCurrent();
		// Both sides settled: fresh pair, means 30 vs 15 → +100%.
		await waitFor(() => expect(screen.getByText('40 ms')).toBeTruthy());
		expect(screen.getByText('+100.0%')).toBeTruthy();
	});

	it('quantizes the previous-window key to the bucket grid so ticks within one bucket cache-hit', async () => {
		const params = makeInstanceParams(() => []);
		const { client } = makeWrapper(params);
		const post = params.instanceClient.post as unknown as ReturnType<typeof vi.fn>;
		const bodies = () => post.mock.calls.map((c) => c[1] as PostBody);
		const tile = (start: number, end: number) => (
			<QueryClientProvider client={client}>
				<AnalyticsProvider
					value={{ timeRange: { startTime: start, endTime: end }, bucketMs: BUCKET, instanceParams: params }}
				>
					<KpiTile def={durationTile} />
				</AnalyticsProvider>
			</QueryClientProvider>
		);

		// Unaligned window [250s, 370s] → previous quantized to [120s, 240s].
		const { rerender } = render(tile(250_000, 370_000));
		await waitFor(() => expect(bodies()).toHaveLength(2));
		expect(bodies()).toContainEqual(expect.objectContaining({ start_time: 120_000, end_time: 240_000 }));

		// A refresh tick within the same bucket ([280s, 400s] still floors to
		// 240s) re-fetches only the current window; the previous-window key is
		// unchanged and served from the staleTime-Infinity cache.
		rerender(tile(280_000, 400_000));
		await waitFor(() => expect(bodies()).toHaveLength(3));
		expect(bodies().filter((b) => b.end_time === 240_000)).toHaveLength(1);

		// Crossing a bucket boundary ([310s, 430s] floors to 300s) issues a
		// fresh previous-window POST for [180s, 300s].
		rerender(tile(310_000, 430_000));
		await waitFor(() => expect(bodies()).toHaveLength(5));
		expect(bodies()).toContainEqual(expect.objectContaining({ start_time: 180_000, end_time: 300_000 }));
	});
});

describe('KpiSparkline', () => {
	it('centers a flat series instead of dividing by zero', () => {
		const { container } = render(
			<KpiSparkline points={[{ x: 0, y: 5 }, { x: 100, y: 5 }]} xDomain={[0, 100]} />,
		);
		const paths = container.querySelectorAll('path');
		// Two points render only the accent segment (the base path would be a
		// MoveTo-only element).
		expect(paths.length).toBe(1);
		for (const d of [...paths].map((p) => p.getAttribute('d') ?? '')) {
			// VIEW_H / 2 = 16 for every y coordinate.
			expect(d.match(/,(\d+\.\d+)/g)?.every((m) => m === ',16.00')).toBe(true);
		}
	});

	it('renders no svg with fewer than 2 points', () => {
		const { container } = render(<KpiSparkline points={[{ x: 0, y: 5 }]} xDomain={[0, 100]} />);
		expect(container.querySelector('svg')).toBeNull();
	});
});

describe('KpiStrip', () => {
	it('renders all five tiles with identical treatment (symmetry audit)', async () => {
		const params = makeInstanceParams(() => []);
		const { Wrapper } = makeWrapper(params);
		render(<KpiStrip />, { wrapper: Wrapper });

		// Every tile resolves to the same absent-data state: em-dash, no delta.
		await waitFor(() => expect(screen.getAllByText('—')).toHaveLength(KPI_TILES.length));
		for (const def of KPI_TILES) {
			expect(screen.getByText(def.label)).toBeTruthy();
		}
		expect(screen.queryByText(/vs prev/)).toBeNull();
		// 5 metrics × (current + previous window) POSTs, nothing more.
		const post = params.instanceClient.post as unknown as ReturnType<typeof vi.fn>;
		expect(post.mock.calls).toHaveLength(KPI_TILES.length * 2);
	});
});

// Harper 5.5 averages each bucket's rows (harper#5181). A 6.5 h window at 1 h
// buckets: the newest bucket is half an hour of readings averaged to 30 ms,
// while the newest reading is 80 ms.
describe('KpiTile on Harper that averages buckets', () => {
	const MIN = 60_000;
	const HOUR = 60 * MIN;
	const W = { startTime: 100 * HOUR, endTime: 106 * HOUR + 30 * MIN, bucketMs: HOUR };

	function bucketRow(start: number, bucketRows: number) {
		return {
			id: start,
			time: Math.min(start + HOUR, W.endTime) - MIN,
			node: 'n1',
			period: MIN,
			path: '/a',
			count: 100 * bucketRows,
			p95: 30,
			bucketRows,
		};
	}
	const bucketed = (bucketRows: number) =>
		Array.from({ length: 7 }, (_, k) => bucketRow(W.startTime + k * HOUR, k === 6 ? 30 : bucketRows));
	const NEWEST = [
		{ id: W.endTime - 2 * MIN, time: W.endTime - 2 * MIN, node: 'n1', period: MIN, path: '/a', count: 100, p95: 45 },
		{ id: W.endTime - MIN, time: W.endTime - MIN, node: 'n1', period: MIN, path: '/a', count: 100, p95: 80 },
	];

	/** Window and previous-window POSTs carry bucket_ms; the newest-rows POST does not. */
	function handler(newest: () => unknown[] | Promise<unknown[]>, rows = bucketed(60)) {
		return (body: PostBody) => (body.bucket_ms ? rows : newest());
	}
	const posts = (params: InstanceClientIdConfig & InstanceTypeConfig) =>
		(params.instanceClient.post as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1] as PostBody);

	it('reads the headline from the newest raw rows, fetched over the last 15 minutes', async () => {
		const params = makeInstanceParams(handler(() => NEWEST));
		const { Wrapper } = makeWrapper(params, W);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('80 ms')).toBeTruthy());
		const raw = posts(params).filter((b) => !b.bucket_ms);
		expect(raw).toEqual([
			expect.objectContaining({ metric: durationTile.metric, start_time: W.endTime - 15 * MIN, end_time: W.endTime }),
		]);
	});

	it('falls back to the newest bucket when the newest stretch recorded nothing', async () => {
		const params = makeInstanceParams(handler(() => []));
		const { Wrapper } = makeWrapper(params, W);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('30 ms')).toBeTruthy());
	});

	it('falls back to the newest bucket when the newest-rows fetch fails', async () => {
		const params = makeInstanceParams(handler(() => Promise.reject(new Error('boom'))));
		const { Wrapper } = makeWrapper(params, W);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('30 ms')).toBeTruthy());
	});

	it('keeps the skeleton, never the bucket average, while the newest rows are in flight', async () => {
		const params = makeInstanceParams(handler(() => new Promise<unknown[]>(() => {})));
		const { Wrapper } = makeWrapper(params, W);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(posts(params).some((b) => !b.bucket_ms)).toBe(true));
		expect(screen.getByRole('status').getAttribute('aria-label')).toBe(`Loading ${durationTile.label}`);
		expect(screen.queryByText('30 ms')).toBeNull();
	});

	it('adds no request when no bucket folded more than one row', async () => {
		const params = makeInstanceParams(handler(() => NEWEST, bucketed(1).slice(0, 6)));
		const { Wrapper } = makeWrapper(params, W);
		render(<KpiTile def={durationTile} />, { wrapper: Wrapper });

		await waitFor(() => expect(screen.getByText('30 ms')).toBeTruthy());
		expect(posts(params).filter((b) => !b.bucket_ms)).toHaveLength(0);
		expect(posts(params)).toHaveLength(2);
	});
});
