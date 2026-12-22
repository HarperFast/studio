// Rates of additive counters over a chart point (#2278).
//
// Harper stores a row only for a period with activity, so a row's value over
// its own period is the rate while the series was active. A point's rate is
// the amount its rows carry over the time the point covers.
import { placeBucketedRows } from '@/integrations/api/instance/status/getAnalytics';
import { describe, expect, it } from 'vitest';
import { getPreset } from '../../context/timePresets';
import { recomputeRequestRate } from '../../pipeline/derived/request-rate';
import { runPipeline } from '../../pipeline/pipeline';
import { resourceUsageSpec } from '../../pipeline/resource-usage';
import { wrapperMetrics } from '../../pipeline/wrapperMetrics';
import type { AnalyticsDataPoint, MetricSpec, SeriesData, SeriesPoint, TimeRange } from '../../types/analytics';

const bytesSentSpec = wrapperMetrics['bytes-sent'].spec;
const MIN = 60_000;
const HOUR = 60 * MIN;

const chart = (spec: MetricSpec, rows: AnalyticsDataPoint[], window: TimeRange, perNode = false): SeriesData =>
	runPipeline(spec, rows, window, [], { snapToPeriod: true, downsampleToWindow: true, perNode });

const pointsOf = (data: SeriesData, key: string): SeriesPoint[] => data.series.find((s) => s.key === key)!.points;

const ys = (points: SeriesPoint[]) => points.map((p) => (p.y === null ? null : Math.round(p.y * 1e9) / 1e9));

/** A window around `at` on a `bucketMs` lattice, wide enough that `at`'s bucket is whole. */
const around = (at: number, bucketMs: number): TimeRange => ({
	startTime: at - 4 * bucketMs,
	endTime: at + 4 * bucketMs,
	bucketMs,
});

/** What Harper 5.5 returns for one (bucket, node, path) of bytes-sent: `count`
 *  averaged per row, `mean` per request, and how many rows it folded. */
const bucketRow = (
	bucket: number,
	fields: { node?: string; path?: string; bytesPerRow: number; bucketRows: number; time?: number },
): AnalyticsDataPoint => ({
	id: bucket,
	time: fields.time ?? bucket,
	node: fields.node ?? 'a',
	type: 'http',
	path: fields.path ?? '/a',
	count: 1,
	mean: fields.bytesPerRow,
	period: MIN,
	bucketRows: fields.bucketRows,
});

/** One stored row from Harper before 5.5. */
const storedRow = (time: number, bytes: number, node = 'a', path = '/a'): AnalyticsDataPoint => ({
	time,
	node,
	type: 'http',
	path,
	count: 1,
	mean: bytes,
	period: MIN,
});

describe('a point covering a series active in part of it', () => {
	it('reads the issue example as 2 B/s, not 3: two paths in a 2-minute bucket', () => {
		// Path A sends 120 B in the first minute only; path B 60 B in each minute.
		// 240 B over 120 s.
		const T = 1000 * 2 * MIN;
		const rows = placeBucketedRows([
			bucketRow(T, { path: '/a', bytesPerRow: 120, bucketRows: 1, time: T + 1000 }),
			bucketRow(T, { path: '/b', bytesPerRow: 60, bucketRows: 2, time: T + MIN + 1000 }),
		], 2 * MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, 2 * MIN)), 'http'))).toEqual([2]);
	});

	it('reads the bytes of a bucket whose rows carried different request counts', () => {
		// Harper folds rows (1 request of 100 kB) and (99 of 100 B): `count` per
		// row, `mean` per request (harper resources/analytics/read.ts, foldIntoBucket).
		const T = 1000 * 2 * MIN;
		const row = { ...bucketRow(T, { bytesPerRow: 0, bucketRows: 2 }), count: 50, mean: (100_000 + 99 * 100) / 100 };
		const points = pointsOf(chart(bytesSentSpec, placeBucketedRows([row], 2 * MIN), around(T, 2 * MIN)), 'http');
		expect(points[0].y).toBeCloseTo(109_900 / 120, 9);
	});

	it('reads the same traffic from stored rows as 2 B/s', () => {
		const T = 1000 * 2 * MIN;
		// A point on a 2-minute lattice spans the minute either side of it.
		const rows = [storedRow(T - MIN, 120, 'a', '/a'), storedRow(T - MIN, 60, 'a', '/b'), storedRow(T, 60, 'a', '/b')];
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, 2 * MIN)), 'http'))).toEqual([2]);
	});

	it('spreads one busy minute over the hour of a bucketed row', () => {
		const T = 1000 * HOUR;
		const rows = placeBucketedRows([bucketRow(T, { bytesPerRow: 3600, bucketRows: 1 })], HOUR);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, HOUR)), 'http'))).toEqual([1]);
	});

	it('spreads one busy minute over the hour when older Harper returns stored rows', () => {
		const T = 1000 * HOUR;
		const rows = [storedRow(T, 3600)];
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, HOUR)), 'http'))).toEqual([1]);
	});

	it('takes each node over the whole bucket before summing nodes', () => {
		// Node a serves 1 B/s in the first hour of a 2-hour bucket, node b in the
		// second. The cluster never moved more than 1 B/s.
		const T = 1000 * 2 * HOUR;
		const rows = placeBucketedRows([
			{ ...bucketRow(T, { node: 'a', bytesPerRow: 60, bucketRows: 60 }), time: T + HOUR - MIN },
			{ ...bucketRow(T, { node: 'b', bytesPerRow: 60, bucketRows: 60 }), time: T + 2 * HOUR - MIN },
		], 2 * HOUR);
		const window = around(T, 2 * HOUR);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, window), 'http'))).toEqual([1]);
		const perNode = chart(bytesSentSpec, rows, window, true).series;
		expect(perNode.map((s) => [s.node, ys(s.points)])).toEqual([['a', [0.5]], ['b', [0.5]]]);
	});

	it('uses the bucket Harper actually returned when it was coarser than the pick', () => {
		// getAnalytics fetches a coarser bucket when a response overflows; a row
		// active for one hour of its 2-hour bucket is half its active rate.
		const T = 1000 * 2 * HOUR;
		const rows = placeBucketedRows([bucketRow(T, { bytesPerRow: 60, bucketRows: 60 })], 2 * HOUR);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, HOUR)), 'http'))).toEqual([0.5]);
	});

	it('applies to field-mode specs and to a max across nodes', () => {
		// resource-usage: node a reported for the first half of the hour only
		// (restarted), node b all hour. Disk writes sum the nodes; page faults
		// take the busiest node.
		const T = 1000 * HOUR;
		const row = (node: string, bucketRows: number): AnalyticsDataPoint => ({
			id: T,
			time: T,
			node,
			period: MIN,
			bucketRows,
			cpuUtilization: 0.5,
			fsWrite: 6000,
			majorPageFault: 600,
			voluntaryContextSwitches: 0,
			involuntaryContextSwitches: 0,
		});
		const out = chart(resourceUsageSpec, placeBucketedRows([row('a', 30), row('b', 60)], HOUR), around(T, HOUR));
		// 6000 B per minute is 100 B/s while active: a 50 + b 100.
		expect(ys(pointsOf(out, 'fsWrite'))).toEqual([150]);
		expect(ys(pointsOf(out, 'majorPageFault'))).toEqual([10]);
	});

	it('reads a lone minute in a complete 2-minute point at half its rate', () => {
		const T = 1000 * 2 * MIN;
		const window = around(T, 2 * MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, [storedRow(T, 60_000)], window), 'http'))).toEqual([500]);
		const bucketed = placeBucketedRows([bucketRow(T, { bytesPerRow: 60_000, bucketRows: 1 })], 2 * MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, bucketed, window), 'http'))).toEqual([500]);
		const [series] = recomputeRequestRate([{ ...storedRow(T, 0), count: 60 }], window, []).series;
		expect(ys(series.points)).toEqual([0.5]);
	});

	it('gives a point the same total whichever dimension the chart stacks by', () => {
		const T = 1000 * 2 * MIN;
		const rows = placeBucketedRows([
			bucketRow(T, { path: '/a', bytesPerRow: 120, bucketRows: 1 }),
			bucketRow(T, { path: '/b', bytesPerRow: 60, bucketRows: 2 }),
		], 2 * MIN);
		const byPath = { ...bytesSentSpec, series: { ...bytesSentSpec.series, dimension: 'path' } } as MetricSpec;
		const total = (data: SeriesData) => data.series.reduce((sum, s) => sum + (s.points[0].y ?? 0), 0);
		const window = around(T, 2 * MIN);
		expect(total(chart(byPath, rows, window))).toBeCloseTo(2, 9);
		expect(total(chart(bytesSentSpec, rows, window))).toBeCloseTo(2, 9);
	});

	it('keeps nodes Harper names by number apart', () => {
		// Harper sends the numeric node id when it cannot look up the hostname.
		const T = 1000 * 2 * MIN;
		const byId = (row: AnalyticsDataPoint, id: number) => ({ ...row, node: id as unknown as string });
		const rows = placeBucketedRows([
			byId(bucketRow(T - MIN, { bytesPerRow: 60_000, bucketRows: 2 }), 1),
			byId(bucketRow(T, { bytesPerRow: 60_000, bucketRows: 1 }), 2),
		], MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, 2 * MIN)), 'http'))).toEqual([1500]);
	});

	it('takes nodes Harper names by number as separate nodes', () => {
		const T = 1000 * MIN;
		const row = (node: number): AnalyticsDataPoint => ({
			id: T,
			time: T,
			node: node as unknown as string,
			period: MIN,
			bucketRows: 1,
			fsWrite: 6000,
			majorPageFault: 600,
			voluntaryContextSwitches: 0,
			involuntaryContextSwitches: 0,
		});
		const out = chart(resourceUsageSpec, placeBucketedRows([row(1), row(2)], MIN), around(T, MIN));
		expect(ys(pointsOf(out, 'fsWrite'))).toEqual([200]);
		expect(ys(pointsOf(out, 'majorPageFault'))).toEqual([10]);
	});

	it('keeps an over-packed bucket of one path from diluting another in a coarser point', () => {
		// 1-minute buckets on a 2-minute lattice; the one for /a folded two rows.
		const T = 1000 * 2 * MIN;
		const rows = placeBucketedRows([
			bucketRow(T - MIN, { path: '/a', bytesPerRow: 60_000, bucketRows: 2 }),
			bucketRow(T, { path: '/b', bytesPerRow: 60_000, bucketRows: 1 }),
		], MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, 2 * MIN)), 'http'))).toEqual([1500]);
	});

	it('takes a rate field over only the rows that carry it', () => {
		// Two 1-minute buckets, each folding two rows, in one 2-minute point; only
		// the second has a disk-write figure.
		const T = 1000 * 2 * MIN;
		const row = (bucket: number, fsWrite?: number): AnalyticsDataPoint => ({
			id: bucket,
			time: bucket,
			node: 'a',
			period: MIN,
			bucketRows: 2,
			...(fsWrite === undefined ? {} : { fsWrite }),
			majorPageFault: 600,
			voluntaryContextSwitches: 0,
			involuntaryContextSwitches: 0,
		});
		for (const missing of [undefined, Number.NaN]) {
			const rows = placeBucketedRows([row(T - MIN, missing), row(T, 6000)], MIN);
			const out = chart(resourceUsageSpec, rows, around(T, 2 * MIN));
			expect(ys(pointsOf(out, 'fsWrite')), String(missing)).toEqual([100]);
			expect(ys(pointsOf(out, 'majorPageFault'))).toEqual([10]);
		}
	});
});

describe('a series active throughout', () => {
	/** Harper 5.5 rows for a steady 1000 B/s over `window`: one bucketed row per
	 *  bucket, folding the minutes of it inside the window. */
	function steadyBucketedRows(window: TimeRange, bucketMs: number): AnalyticsDataPoint[] {
		const rows: AnalyticsDataPoint[] = [];
		for (
			let bucket = Math.floor(window.startTime / bucketMs) * bucketMs;
			bucket <= window.endTime;
			bucket += bucketMs
		) {
			// Stored rows land each minute on the minute; count the ones inside the window.
			const first = Math.max(bucket, Math.ceil(window.startTime / MIN) * MIN);
			const last = Math.min(bucket + bucketMs - MIN, Math.floor(window.endTime / MIN) * MIN);
			if (last < first) { continue; }
			const bucketRows = (last - first) / MIN + 1;
			rows.push(bucketRow(bucket, { bytesPerRow: 60_000, bucketRows, time: last }));
		}
		return placeBucketedRows(rows, bucketMs);
	}

	for (const id of ['1h', '6h', '24h', '7d', '30d'] as const) {
		it(`${id}: every bucketed point stays 1000 B/s, the window's partial first and newest included`, () => {
			const preset = getPreset(id);
			// A live window: `now` is 10 minutes and 2 seconds past a bucket edge.
			const end = 7_000 * preset.bucketMs + 10 * MIN + 2000;
			const window = { startTime: end - preset.durationMs, endTime: end, bucketMs: preset.bucketMs };
			const points = pointsOf(chart(bytesSentSpec, steadyBucketedRows(window, preset.bucketMs), window), 'http');
			expect(points.length).toBeGreaterThan(20);
			for (const p of points) { expect(p.y, `bucket ${p.x}`).toBeCloseTo(1000, 6); }
		});
	}

	it('keeps the newest minute bucket at its rate two seconds into the minute', () => {
		const end = 7_000 * HOUR + 2000;
		const window = { startTime: end - HOUR, endTime: end, bucketMs: MIN };
		const rows = placeBucketedRows(
			[bucketRow(end - 2000, { bytesPerRow: 60_000, bucketRows: 1, time: end - 1000 })],
			MIN,
		);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, window), 'http'))).toEqual([1000]);
	});

	it('never reads above the rate while active when an irregular cadence packs extra rows into a bucket', () => {
		// Harper's aggregation runs on a half-period timer, so a 2-minute bucket
		// can fold three 60 s rows.
		const T = 1000 * 2 * MIN;
		const rows = placeBucketedRows([bucketRow(T, { bytesPerRow: 60_000, bucketRows: 3 })], 2 * MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, 2 * MIN)), 'http'))).toEqual([1000]);
	});

	it('never reads above the rate while active when two runs land in one minute', () => {
		const T = 1000 * HOUR;
		const rows = [storedRow(T - 20_000, 60_000), storedRow(T + 20_000, 60_000)];
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, MIN)), 'http'))).toEqual([1000]);
		expect(ys(pointsOf(chart(bytesSentSpec, [...rows].reverse(), around(T, MIN)), 'http'))).toEqual([1000]);
	});

	it('keeps the newest point at its rate when 2-minute buckets meet a coarser lattice', () => {
		// The point at T holds the buckets from T − 4 min to T + 4 min; the last
		// has its first minute 5 min 30 s in.
		const T = 1000 * 10 * MIN;
		const end = T + 5 * MIN + 30_000;
		const window = { startTime: end - HOUR, endTime: end, bucketMs: 10 * MIN };
		const buckets: AnalyticsDataPoint[] = [];
		for (let b = Math.ceil(window.startTime / (2 * MIN)) * 2 * MIN; b <= T + 4 * MIN; b += 2 * MIN) {
			buckets.push(bucketRow(b, { bytesPerRow: 60_000, bucketRows: b < T + 4 * MIN ? 2 : 1 }));
		}
		const points = pointsOf(chart(bytesSentSpec, placeBucketedRows(buckets, 2 * MIN), window), 'http');
		expect(points.at(-1)!.x).toBe(T);
		expect(ys(points)).toEqual(points.map(() => 1000));
	});

	it('reads a complete bucket one row short as active for that share of it', () => {
		const T = 1000 * 5 * MIN;
		const rows = placeBucketedRows([bucketRow(T, { bytesPerRow: 60_000, bucketRows: 4 })], 5 * MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, around(T, 5 * MIN)), 'http'))).toEqual([800]);
	});

	it('reads the newest bucket at its rate before its last row is written', () => {
		// 4 min 50 s into a 5-minute bucket, its fifth minute has no row yet.
		const bucket = 7_000 * 5 * MIN;
		const end = bucket + 4 * MIN + 50_000;
		const window = { startTime: end - 24 * HOUR, endTime: end, bucketMs: 5 * MIN };
		const rows = placeBucketedRows([bucketRow(bucket, { bytesPerRow: 60_000, bucketRows: 4 })], 5 * MIN);
		expect(ys(pointsOf(chart(bytesSentSpec, rows, window), 'http'))).toEqual([1000]);
	});

	for (const id of ['6h', '24h', '7d'] as const) {
		for (const second of [0.5, 31, 59.5]) {
			it(`${id}: every point from stored rows stamped ${second} s past the minute stays 1000 B/s`, () => {
				const preset = getPreset(id);
				const end = 7_000 * preset.bucketMs + 10 * MIN + 2000;
				const window = { startTime: end - preset.durationMs, endTime: end, bucketMs: preset.bucketMs };
				const rows: AnalyticsDataPoint[] = [];
				for (let t = Math.ceil((window.startTime - second * 1000) / MIN) * MIN + second * 1000; t <= end; t += MIN) {
					rows.push(storedRow(t, 60_000));
				}
				const points = pointsOf(chart(bytesSentSpec, rows, window), 'http');
				expect(points.length).toBeGreaterThan(20);
				for (const p of points) { expect(p.y, `bucket ${p.x}`).toBeCloseTo(1000, 6); }
			});
		}
	}

	it('keeps the oldest point at its rate when its first row falls just before the window', () => {
		const T = 1000 * 2 * MIN;
		const window = { startTime: T - 70_000, endTime: T + 10 * MIN, bucketMs: 2 * MIN };
		const rows: AnalyticsDataPoint[] = [];
		for (let t = T - MIN + 31_000; t <= window.endTime; t += MIN) { rows.push(storedRow(t, 60_000)); }
		const points = pointsOf(chart(bytesSentSpec, rows, window), 'http');
		expect(points[0].x).toBe(T);
		expect(ys(points)).toEqual(points.map(() => 1000));
	});

	it('keeps the newest point at its rate when minute buckets meet a coarser lattice', () => {
		// The point at T holds the buckets from T − 2 min to T + 2 min, and the
		// last of them is not written 40 s in.
		const T = 1000 * 5 * MIN;
		const end = T + 2 * MIN + 40_000;
		const window = { startTime: end - HOUR, endTime: end, bucketMs: 5 * MIN };
		const buckets: AnalyticsDataPoint[] = [];
		for (let b = Math.ceil(window.startTime / MIN) * MIN; b < T + 2 * MIN; b += MIN) {
			buckets.push(bucketRow(b, { bytesPerRow: 60_000, bucketRows: 1 }));
		}
		const points = pointsOf(chart(bytesSentSpec, placeBucketedRows(buckets, MIN), window), 'http');
		expect(points.at(-1)!.x).toBe(T);
		expect(ys(points)).toEqual(points.map(() => 1000));
	});
});

describe('request rate', () => {
	const requests = (bucket: number, node: string, perRow: number, bucketRows: number): AnalyticsDataPoint => ({
		id: bucket,
		time: bucket,
		node,
		path: '/dogs',
		method: 'GET',
		type: 'rest',
		count: perRow,
		period: MIN,
		bucketRows,
	});

	it('takes each node over the whole bucket before summing nodes', () => {
		const T = 1000 * 2 * HOUR;
		const rows = placeBucketedRows([requests(T, 'a', 60, 60), requests(T, 'b', 60, 60)], 2 * HOUR);
		const [series] = recomputeRequestRate(rows, around(T, 2 * HOUR), []).series;
		expect(ys(series.points)).toEqual([1]);
	});

	it('spreads one busy minute over the hour', () => {
		const T = 1000 * HOUR;
		const rows = placeBucketedRows([requests(T, 'a', 3600, 1)], HOUR);
		const [series] = recomputeRequestRate(rows, around(T, HOUR), []).series;
		expect(ys(series.points)).toEqual([1]);
	});

	it('keeps a method whose bucket folded an extra row from diluting another', () => {
		const T = 1000 * MIN;
		const rows = placeBucketedRows([requests(T, 'a', 60, 2), { ...requests(T, 'a', 6, 1), method: 'POST' }], MIN);
		const [series] = recomputeRequestRate(rows, around(T, MIN), []).series;
		// GET 120 requests over its two rows' 2 minutes, POST 6 over 1 minute.
		expect(ys(series.points)).toEqual([1.1]);
	});

	it('leaves a row without a count out of the time its point covers', () => {
		const T = 1000 * 2 * HOUR;
		const rows = placeBucketedRows([
			{ ...requests(T - MIN, 'a', 0, 2), count: undefined },
			requests(T, 'a', 60, 1),
		], MIN);
		const [series] = recomputeRequestRate(rows, around(T, 2 * MIN), []).series;
		expect(ys(series.points)).toEqual([0.5]);
	});

	it('counts rows of one run that the series attributes cannot tell apart as one minute', () => {
		const T = 1000 * HOUR;
		const row = (time: number, port: number) => ({
			time,
			node: 'a',
			path: '/dogs',
			method: 'GET',
			port,
			count: 60,
			period: MIN,
		});
		const [series] = recomputeRequestRate([row(T + 3, 80), row(T + 8, 443)], around(T, MIN), []).series;
		expect(ys(series.points)).toEqual([2]);
	});

	it('counts rows of one run once whatever order they arrive in', () => {
		// Two series the attributes cannot tell apart, each grouped together: a
		// point on the 2-minute lattice spans the minute either side of it.
		const T = 1000 * 2 * MIN;
		const row = (time: number, port: number) => ({
			time,
			node: 'a',
			path: '/dogs',
			method: 'GET',
			port,
			count: 60,
			period: MIN,
		});
		const rows = [row(T - MIN + 3, 80), row(T + 3, 80), row(T - MIN + 8, 443), row(T + 8, 443)];
		const [series] = recomputeRequestRate(rows, around(T, 2 * MIN), []).series;
		expect(ys(series.points)).toEqual([2]);
	});

	it('counts methods written a few milliseconds apart as one minute', () => {
		// Stored rows of one aggregation run carry their own last-entry times.
		const T = 1000 * HOUR;
		const stored = (time: number, method: string) => ({
			time,
			node: 'a',
			path: '/dogs',
			method,
			count: 60,
			period: MIN,
		});
		const rows = [stored(T + 3, 'GET'), stored(T + 8, 'PUT')];
		const [series] = recomputeRequestRate(rows, around(T, MIN), []).series;
		expect(ys(series.points)).toEqual([2]);
	});
});

describe('hiding a series', () => {
	// Type b reports 9 of the 10 minutes of a point, type a one. Were a point's
	// time worked out per node, b's rows would decide a's rate, and hiding b
	// would move a.
	const T = 1000 * 10 * MIN;
	const rows = [
		{ ...storedRow(T, 60_000, 'n1'), type: 'a' },
		{ ...storedRow(T, 60_000, 'n2'), type: 'a' },
		...Array.from({ length: 9 }, (_, i) => ({ ...storedRow(T - 4 * MIN + i * MIN, 60_000, 'n1'), type: 'b' })),
	];
	const window = around(T, 10 * MIN);

	it('leaves the series still shown where they were, for a type chip', () => {
		const shown = pointsOf(chart(bytesSentSpec, rows, window), 'a');
		const alone = pointsOf(chart(bytesSentSpec, rows.filter((r) => r.type === 'a'), window), 'a');
		expect(ys(alone)).toEqual(ys(shown));
		expect(ys(shown)).toEqual([200]);
	});

	it('leaves the node still shown where it was, for a node chip', () => {
		const n1 = chart(bytesSentSpec, rows, window, true).series.find((s) => s.node === 'n1' && s.dim === 'a')!;
		const withoutN2 = rows.filter((r) => r.node !== 'n2');
		expect(ys(pointsOf(chart(bytesSentSpec, withoutN2, window), 'a'))).toEqual(ys(n1.points));
	});

	it('leaves a request path where it was when another is selected away', () => {
		const requests = rows.map((r) => ({ ...r, path: r.type === 'a' ? '/a' : '/b', count: 60 }));
		const both = recomputeRequestRate(requests, window, []).series.find((s) => s.key === '/a')!;
		const alone = recomputeRequestRate(requests.filter((r) => r.path === '/a'), window, []).series[0];
		expect(ys(alone.points)).toEqual(ys(both.points));
		expect(ys(both.points)).toEqual([0.2]);
	});
});

describe('a row without a usable period', () => {
	it("is taken over the spec's fallback period, never read as an infinite rate", () => {
		const T = 1000 * 10 * MIN;
		for (const period of [0, -1, Number.NaN, undefined]) {
			const rows = [{ ...storedRow(T, 60_000), period }] as AnalyticsDataPoint[];
			const points = pointsOf(chart(bytesSentSpec, rows, around(T, 10 * MIN)), 'http');
			expect(ys(points), `period ${period}`).toEqual([100]);
		}
	});
});

describe('without the window fold', () => {
	it('keeps a stored row on its period, a rate over that period', () => {
		const T = 1000 * HOUR;
		const out = runPipeline(bytesSentSpec, [storedRow(T + 500, 60_000)], around(T, MIN), [], { snapToPeriod: true });
		expect(pointsOf(out, 'http')).toEqual([expect.objectContaining({ x: T, y: 1000 })]);
	});
});
