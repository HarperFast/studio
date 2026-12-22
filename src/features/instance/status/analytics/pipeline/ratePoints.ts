// The chart point a rate row lands in, and the time its amount is a rate over.
//
// Harper stores a row only for a period with activity, so a row's amount over
// its own `period` is the rate while active, not over the point. A point's rate
// is its rows' total over the time the point covers inside the window, worked
// out for each stored series on its own, so neither a chart's grouping nor a
// hidden series moves another series' value.
//
// Only where the window cuts a point does a series that fills the cut span to
// within one row count as active throughout: the newest row may not be written.
// A series idle in that last row's time reads up to one row high there.
import { foldedRowCount } from '@/integrations/api/instance/status/getAnalytics';
import type { AnalyticsDataPoint, TimeRange } from '../types/analytics';

// What makes a stored row its own series besides `node`: the attributes Harper
// buckets by (SERIES_ATTRIBUTES in harper resources/analytics/read.ts).
const SERIES_ATTRIBUTES = ['metric', 'path', 'method', 'type', 'thread', 'database', 'table', 'log', 'series'];

// Harper stamps every row of one aggregation run with the run's last raw
// report, and the next run starts after it (harper
// resources/analytics/write.ts, aggregation). Rows of one series stamped within
// this of each other cover about the same time, so it counts once.
const SAME_RUN_MS = 1000;

/** Per record, where it is drawn and the time (ms) its amount is a rate over;
 *  `durationMs` is NaN for a record left out. */
export interface RatePlacement {
	x: Float64Array;
	durationMs: Float64Array;
}

export interface RatePlacementOptions {
	window: TimeRange;
	latticeMs: number | undefined;
	snap: boolean;
}

interface Group {
	start: number;
	end: number;
	times: number[];
	claims: number[];
	slack: number;
	durationMs: number;
}

// Records are not mutated once fetched, and each renderer runs the pipeline
// over the same ones, so a record's key is built once.
const seriesKeys = new WeakMap<AnalyticsDataPoint, string>();

/**
 * Places each record on its chart point. With a lattice, a row Harper bucketed
 * keeps its own bucket unless the lattice is coarser, and any other row moves
 * to the nearest lattice point, where the window fold would put it. Without
 * one, a stored row stays put and is a rate over its own period. `timeOf`
 * returns null to leave a record out.
 */
export function placeRateRows(
	records: readonly AnalyticsDataPoint[],
	timeOf: (index: number) => number | null,
	periodOf: (record: AnalyticsDataPoint) => number,
	{ window, latticeMs, snap }: RatePlacementOptions,
): RatePlacement {
	const lattice = typeof latticeMs === 'number' && Number.isFinite(latticeMs) && latticeMs > 0 ? latticeMs : 0;
	const x = new Float64Array(records.length);
	const durationMs = new Float64Array(records.length).fill(Number.NaN);
	let groupIndex: Int32Array | undefined;
	const groups: Group[] = [];
	const groupsAt = new Map<number, Map<string, number>>();
	for (let i = 0; i < records.length; i++) {
		const time = timeOf(i);
		if (time === null) { continue; }
		const record = records[i];
		const period = periodOf(record);
		const claim = foldedRowCount(record) * period;
		// Stamped by placeBucketedRows on the rows it placed at their bucket start.
		const bucketMs = record.bucketMs;
		const bucketed = typeof bucketMs === 'number' && Number.isFinite(bucketMs) && bucketMs > 0;
		if (bucketed && bucketMs >= lattice) {
			x[i] = time;
			durationMs[i] = Math.max(claim, spanInWindow(time, time + bucketMs, period, window));
			continue;
		}
		const snapped = snap && !bucketed && typeof record.bucketRows !== 'number';
		const slot = snapped ? Math.round(time / period) * period : time;
		if (!lattice) {
			x[i] = slot;
			durationMs[i] = claim;
			continue;
		}
		const at = Math.round(slot / lattice) * lattice;
		x[i] = at;
		groupIndex ??= new Int32Array(records.length).fill(-1);
		const key = seriesKeyOf(record);
		let atPoint = groupsAt.get(at);
		if (!atPoint) {
			atPoint = new Map();
			groupsAt.set(at, atPoint);
		}
		const index = atPoint.get(key);
		if (index === undefined) {
			atPoint.set(key, groups.length);
			groupIndex[i] = groups.length;
			// The stamps that round to `at`: whole buckets from their start, or
			// whole periods around a snapped stamp.
			const step = bucketed ? bucketMs : snapped ? period : 0;
			const offset = snapped ? -period / 2 : 0;
			groups.push({
				start: firstStepFrom(at - lattice / 2, step) + offset,
				end: firstStepFrom(at + lattice / 2, step) + offset,
				times: [time],
				claims: [claim],
				slack: period,
				durationMs: 0,
			});
			continue;
		}
		groupIndex[i] = index;
		const group = groups[index];
		group.times.push(time);
		group.claims.push(claim);
		group.slack = Math.min(group.slack, period);
	}
	for (const group of groups) {
		const covered = coveredTime(group.times, group.claims);
		group.durationMs = Math.max(covered, spanInWindow(group.start, group.end, group.slack, window));
	}
	if (groupIndex) {
		for (let i = 0; i < records.length; i++) {
			if (groupIndex[i] >= 0) { durationMs[i] = groups[groupIndex[i]].durationMs; }
		}
	}
	return { x, durationMs };
}

function firstStepFrom(time: number, step: number): number {
	return step ? Math.ceil(time / step) * step : time;
}

/** Each run's largest claim, summed: rows stamped within SAME_RUN_MS of a
 *  run's first row belong to it, in whatever order they arrive. */
function coveredTime(times: number[], claims: number[]): number {
	let order: number[] | undefined;
	for (let j = 1; j < times.length; j++) {
		if (times[j] < times[j - 1]) {
			order = times.map((_, k) => k).sort((a, b) => times[a] - times[b]);
			break;
		}
	}
	let covered = 0;
	let runStart = Number.NEGATIVE_INFINITY;
	let runClaim = 0;
	for (let j = 0; j < times.length; j++) {
		const k = order ? order[j] : j;
		if (times[k] - runStart < SAME_RUN_MS) {
			runClaim = Math.max(runClaim, claims[k]);
			continue;
		}
		covered += runClaim;
		runStart = times[k];
		runClaim = claims[k];
	}
	return covered + runClaim;
}

function spanInWindow(start: number, end: number, slack: number, window: TimeRange): number {
	if (start >= window.startTime && end <= window.endTime) { return end - start; }
	return Math.min(end, window.endTime) - Math.max(start, window.startTime) - slack;
}

function seriesKeyOf(record: AnalyticsDataPoint): string {
	const known = seriesKeys.get(record);
	if (known !== undefined) { return known; }
	const node: unknown = record.node;
	let key = typeof node === 'string' || typeof node === 'number' ? String(node) : '';
	for (let i = 0; i < SERIES_ATTRIBUTES.length; i++) {
		const value = record[SERIES_ATTRIBUTES[i]];
		if (value !== undefined) { key += `\0${i}${String(value)}`; }
	}
	seriesKeys.set(record, key);
	return key;
}
