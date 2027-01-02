// Rows Harper 5.5+ buckets itself (`bucket_ms`, HarperFast/harper#5181).
//
// A bucketed row's `id` is the bucket start and its `time` is the newest folded
// row's. Drawn by `time`, one bucket's rows land wherever each node last
// reported: a node that stopped halfway through a bucket rounds onto a
// different point than one that reported to the end, splitting a cross-node sum
// (the #1576 dive), and the window's newest, partial bucket rounds onto the
// previous bucket's point. `placeBucketedRows` draws them at `id` instead.
import { placeBucketedRows } from '@/integrations/api/instance/status/getAnalytics';
import { describe, expect, it } from 'vitest';
import { getPreset } from '../../context/timePresets';
import { recomputeErrorRate } from '../../pipeline/derived/error-rate';
import { isRateTransform } from '../../pipeline/downsample';
import { specRegistry } from '../../pipeline/index';
import { runPipeline } from '../../pipeline/pipeline';
import { aggregateReplicationMatrix } from '../../pipeline/replication-latency';
import { wrapperMetrics } from '../../pipeline/wrapperMetrics';
import { KPI_TILES } from '../../tabs/kpi/kpiTiles';
import type { AnalyticsDataPoint, FieldSpec, MetricSpec, TimeRange } from '../../types/analytics';

const connectionsSpec = wrapperMetrics['connections'].spec;
const MIN = 60_000;
const HOUR_MS = 60 * MIN;

const preset = getPreset('7d');
const BUCKET = preset.bucketMs;
const END = 492_000 * BUCKET + 10 * MIN; // ten minutes into the newest bucket
const window: TimeRange = { startTime: END - preset.durationMs, endTime: END, bucketMs: BUCKET };
const firstBucket = Math.floor(window.startTime / BUCKET) * BUCKET;
const lastBucket = Math.floor(END / BUCKET) * BUCKET;

/** What Harper returns for `connections` over `window` with `bucket_ms`: one
 *  row per bucket and node, `time` from the newest row folded into it. Node b
 *  restarts in one bucket and reports only its first 29 minutes. */
function harperBucketedRows(): AnalyticsDataPoint[] {
	const rows: AnalyticsDataPoint[] = [];
	const restartBucket = firstBucket + 50 * BUCKET;
	for (let bucket = firstBucket; bucket <= lastBucket; bucket += BUCKET) {
		const partial = bucket === lastBucket;
		const newest = (offset: number) => bucket + (partial ? 9 * MIN : BUCKET - offset);
		rows.push({
			id: bucket,
			time: newest(90_000),
			type: 'mqtt',
			node: 'a',
			connections: 100,
			period: 60_000,
			bucketRows: 40,
		});
		rows.push({
			id: bucket,
			time: bucket === restartBucket ? bucket + 29 * MIN : newest(45_000),
			type: 'mqtt',
			node: 'b',
			connections: 100,
			period: 60_000,
			bucketRows: bucket === restartBucket ? 20 : 40,
		});
	}
	return rows;
}

const mqttPoints = (rows: AnalyticsDataPoint[]) =>
	runPipeline(connectionsSpec, rows, window, [], { snapToPeriod: true, downsampleToWindow: true })
		.series.find((s) => s.key === 'mqtt')!.points;

describe('rows Harper bucketed', () => {
	it('draw one point per bucket, at the bucket start', () => {
		const points = mqttPoints(placeBucketedRows(harperBucketedRows(), BUCKET));
		const buckets = (lastBucket - firstBucket) / BUCKET + 1;
		expect(points.map((p) => p.x)).toEqual(Array.from({ length: buckets }, (_, i) => firstBucket + i * BUCKET));
	});

	it('keep the cluster total in every bucket, including a node that stopped partway', () => {
		for (const p of mqttPoints(placeBucketedRows(harperBucketedRows(), BUCKET))) {
			expect(p.y, `bucket ${p.x}`).toBe(200);
		}
	});
});

describe('placeBucketedRows', () => {
	it('moves a bucketed row to its id, stamps its bucket size, and leaves the rest of it alone', () => {
		const row = { id: 2 * BUCKET, time: 3 * BUCKET - 1, node: 'a', connections: 7, bucketRows: 40 };
		expect(placeBucketedRows([row], BUCKET)).toEqual([{ ...row, time: 2 * BUCKET, bucketMs: BUCKET }]);
	});

	it('returns rows from a build that ignored bucket_ms untouched', () => {
		// No bucketRows: Harper before 5.5 returned the stored rows. Even one whose
		// id happens to sit on a bucket edge keeps its own time.
		const rows = [
			{ id: 2 * BUCKET, time: 2 * BUCKET + 5, node: 'a' },
			{ id: 2 * BUCKET + 90_000, time: 2 * BUCKET + 90_005, node: 'a' },
		];
		expect(placeBucketedRows(rows, BUCKET)).toBe(rows);
	});

	it('does not move a row whose id is off the requested bucket', () => {
		const row = { id: 2 * BUCKET + MIN, time: 2 * BUCKET + 2 * MIN, node: 'a', bucketRows: 1 };
		expect(placeBucketedRows([row], BUCKET)[0].time).toBe(row.time);
	});
});

// A bucketed row is the mean of the rows it folded, so its `count` is a
// per-period average. Wherever a count weighs one row against another it has to
// be scaled back by `bucketRows`, or a node that reported for one minute of a
// bucket weighs as much as one that reported for all of it.
describe('counts in rows Harper bucketed', () => {
	const T = 4 * 60 * MIN;
	const fullHour = { id: T, time: T, node: 'a', period: MIN, bucketRows: 60 };
	const oneMinute = { id: T, time: T, node: 'b', period: MIN, bucketRows: 1 };

	it('weigh each node by the rows it folded in a count-weighted mean', () => {
		const rows = [
			{ ...fullHour, path: '/a', count: 10, p95: 100 },
			{ ...oneMinute, path: '/a', count: 10, p95: 500 },
		];
		const [point] = runPipeline(wrapperMetrics['duration'].spec, rows, { startTime: 0, endTime: 2 * T }, [], {
			snapToPeriod: true,
		}).series.find((s) => s.key === '/a')!.points;
		expect(point.y).toBeCloseTo((600 * 100 + 10 * 500) / 610, 6);
		// 610 requests clear the confidence gate that 20 would not.
		expect(point.count).toBe(610);
	});

	it('sum both sides of the error ratio as totals', () => {
		const rows = [
			{ ...fullHour, path: '/a', count: 100, total: 100 },
			{ ...oneMinute, path: '/a', count: 100, total: 0 },
		];
		const [point] = recomputeErrorRate(rows, { startTime: 0, endTime: 2 * T }, []).series[0].points;
		expect(point.y).toBeCloseTo(100 / 6100, 6);
		expect(point.count).toBe(6100);
	});

	it('weigh replication latency by the rows each path folded', () => {
		const rows = [
			{ ...fullHour, node: 'dest', path: 'src.data.a', count: 10, p95: 100 },
			{ ...oneMinute, node: 'dest', path: 'src.data.b', count: 10, p95: 500 },
		];
		const [cell] = aggregateReplicationMatrix(rows, ['src', 'dest']).cells;
		expect(cell.value).toBeCloseTo((600 * 100 + 10 * 500) / 610, 6);
		expect(cell.count).toBe(610);
	});
});

describe('snapping to the reporting period', () => {
	it('leaves a bucketed row at its bucket start', () => {
		// A 10 minute period does not divide a 15 minute bucket: rounding would
		// move the row to 20 minutes, off the lattice every other row is on.
		const row = {
			id: 15 * MIN,
			time: 15 * MIN,
			node: 'a',
			type: 'mqtt',
			connections: 5,
			period: 10 * MIN,
			bucketRows: 1,
		};
		const out = runPipeline(connectionsSpec, [row], { startTime: 0, endTime: HOUR_MS }, [], { snapToPeriod: true });
		expect(out.series.find((s) => s.key === 'mqtt')!.points.map((p) => p.x)).toEqual([15 * MIN]);
	});
});

// A bucketed row's value is a mean over its rows, so summing a raw value over
// time would read a whole bucket as one period. A rate takes the rows' total
// over the time its point covers instead, each row adding its share of the
// point's rate (ratePoints.ts) — so a rate has to sum.
describe('specs that sum over time', () => {
	const fieldsOf = (spec: MetricSpec): FieldSpec[] =>
		spec.series.kind === 'field' ? spec.series.fields : [spec.series.field];
	const specs = [...Object.values(specRegistry).map((entry) => entry.spec), ...KPI_TILES.map((tile) => tile.spec)];

	it('sum every rate', () => {
		const rates = specs.flatMap((spec) =>
			fieldsOf(spec)
				.filter((field) => isRateTransform(field.transform))
				.map((field) => ({
					name: `${spec.title}: ${field.label}`,
					temporal: field.aggregator?.temporal ?? spec.aggregator.temporal,
				}))
		);
		expect(rates.length).toBeGreaterThan(0);
		expect(rates.filter((field) => field.temporal !== 'sum')).toEqual([]);
	});

	it('sum only rates', () => {
		const summed = specs.flatMap((spec) =>
			fieldsOf(spec)
				.filter((field) => (field.aggregator?.temporal ?? spec.aggregator.temporal) === 'sum')
				.map((field) => ({ name: `${spec.title}: ${field.label}`, transform: field.transform?.kind }))
		);
		expect(summed.length).toBeGreaterThan(0);
		expect(summed.filter((field) => field.transform !== 'rate')).toEqual([]);
	});
});
