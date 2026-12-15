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
import { runPipeline } from '../../pipeline/pipeline';
import { wrapperMetrics } from '../../pipeline/wrapperMetrics';
import type { AnalyticsDataPoint, TimeRange } from '../../types/analytics';

const connectionsSpec = wrapperMetrics['connections'].spec;
const MIN = 60_000;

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
	it('moves a bucketed row to its id and leaves the rest of it alone', () => {
		const row = { id: 2 * BUCKET, time: 3 * BUCKET - 1, node: 'a', connections: 7, bucketRows: 40 };
		expect(placeBucketedRows([row], BUCKET)).toEqual([{ ...row, time: 2 * BUCKET }]);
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
