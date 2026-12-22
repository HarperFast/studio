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
import { foldedRowCount } from '@/integrations/api/instance/status/getAnalytics';
import type { AnalyticsDataPoint, TimeRange } from '../types/analytics';

// What makes a stored row its own series besides `node`: the attributes Harper
// buckets by (SERIES_ATTRIBUTES in harper resources/analytics/read.ts).
const SERIES_ATTRIBUTES = ['metric', 'path', 'method', 'type', 'thread', 'database', 'table', 'log', 'series'];

export interface RatePlacement {
	/** Where each record is drawn; NaN for one left out. */
	x: Float64Array;
	/** The time (ms) each record's amount is a rate over; NaN for one left out. */
	durationMs: Float64Array;
}

interface Group {
	start: number;
	end: number;
	/** Time claimed at the group's first slot, and at any other. Rows sharing a
	 *  slot count once: one aggregation run, should the series attributes not
	 *  tell its rows apart. */
	slot: number;
	claim: number;
	otherSlots?: Map<number, number>;
	slack: number;
	durationMs: number;
}

/**
 * Places each record on its chart point. With `latticeMs` (the chart's render
 * bucket), a row Harper bucketed keeps its own bucket unless the lattice is
 * coarser, and any other row moves to the nearest lattice point, where the
 * window fold would put it. Without it, a stored row stays put and is a rate
 * over its own period. `timeOf` returns null to leave a record out.
 */
export function placeRateRows(
	records: readonly AnalyticsDataPoint[],
	timeOf: (index: number) => number | null,
	periodOf: (record: AnalyticsDataPoint) => number,
	window: TimeRange,
	latticeMs: number | undefined,
): RatePlacement {
	const lattice = typeof latticeMs === 'number' && Number.isFinite(latticeMs) && latticeMs > 0 ? latticeMs : 0;
	const x = new Float64Array(records.length).fill(Number.NaN);
	const durationMs = new Float64Array(records.length).fill(Number.NaN);
	const groupOf: (Group | undefined)[] = [];
	const groups = new Map<string, Group>();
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
		if (!lattice) {
			x[i] = time;
			durationMs[i] = claim;
			continue;
		}
		const slot = bucketed ? time : Math.round(time / period) * period;
		const at = Math.round(slot / lattice) * lattice;
		x[i] = at;
		const key = `${at}\0${typeof record.node === 'string' ? record.node : ''}${seriesKey(record)}`;
		let group = groups.get(key);
		if (!group) {
			group = { start: at - lattice / 2, end: at + lattice / 2, slot, claim, slack: period, durationMs: 0 };
			groups.set(key, group);
		} else if (slot === group.slot) {
			group.claim = Math.max(group.claim, claim);
		} else {
			group.otherSlots ??= new Map();
			group.otherSlots.set(slot, Math.max(group.otherSlots.get(slot) ?? 0, claim));
		}
		group.slack = Math.min(group.slack, period);
		groupOf[i] = group;
	}
	for (const group of groups.values()) {
		let covered = group.claim;
		if (group.otherSlots) {
			for (const claim of group.otherSlots.values()) { covered += claim; }
		}
		group.durationMs = Math.max(covered, spanInWindow(group.start, group.end, group.slack, window));
	}
	for (let i = 0; i < groupOf.length; i++) {
		const group = groupOf[i];
		if (group) { durationMs[i] = group.durationMs; }
	}
	return { x, durationMs };
}

/** `[start, end)` inside the window, less `slack` where the window cuts it. */
function spanInWindow(start: number, end: number, slack: number, window: TimeRange): number {
	if (start >= window.startTime && end <= window.endTime) { return end - start; }
	return Math.min(end, window.endTime) - Math.max(start, window.startTime) - slack;
}

function seriesKey(record: AnalyticsDataPoint): string {
	let key = '';
	for (let i = 0; i < SERIES_ATTRIBUTES.length; i++) {
		const value = record[SERIES_ATTRIBUTES[i]];
		if (value !== undefined) { key += `\0${i}${String(value)}`; }
	}
	return key;
}
