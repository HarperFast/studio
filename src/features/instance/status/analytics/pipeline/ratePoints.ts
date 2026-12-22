// The chart point a rate row lands in, and the time it is a rate over.
//
// Harper stores a row only for a period with activity, so a row's amount over
// its own `period` is the rate while active, not over the point. The rows of
// one (point, node, series) share one duration, so the pipeline's temporal
// `sum` of their shares is that series' rate over the point; nodes combine
// after.
//
// The duration is the point's span inside the window, except for a series
// whose rows cover that span to within one row: it reads as active throughout,
// over the time its rows cover. Harper's half-period aggregation timer can pack
// an extra row into a bucket or slip one into the next, and the newest row may
// not be written yet.
import { renderBucketMs } from '../context/timePresets';
import type { AnalyticsDataPoint, TimeRange } from '../types/analytics';

export interface RateRow {
	/** The row's time, or its bucket's start when Harper bucketed it. */
	time: number;
	/** The row's period in ms; positive. */
	period: number;
	/** Stored rows it stands for (`foldedRowCount`). */
	rows: number;
	node: string;
	/** The row's series within a node — the chart's dimension value. Hiding a
	 *  series removes all of its rows, so no other series' duration moves. */
	series: string | number | undefined;
	/** The bucket Harper folded the row into (`bucketMsOf`); absent on a stored row. */
	bucketMs: number | undefined;
}

/** Size of the bucket Harper folded `record` into: the size `getRawAnalytics`
 *  fetched it at, else the window's. Undefined for a stored row. */
export function bucketMsOf(record: AnalyticsDataPoint, window: TimeRange | undefined): number | undefined {
	if (typeof record.bucketRows !== 'number') { return undefined; }
	const own = record.bucketMs;
	if (typeof own === 'number' && Number.isFinite(own) && own > 0) { return own; }
	return window ? renderBucketMs(window) : undefined;
}

export interface RatePoint {
	/** Where the rate is drawn. */
	x: number;
	/** The time (ms) the row's amount is a rate over. */
	durationMs: number;
}

/** One (point, node, series). */
interface Coverage {
	start: number;
	end: number;
	/** Time claimed at each row slot: `rows × period`, the longest there. Rows
	 *  of one aggregation run, a few ms apart, share a slot. */
	claims: Map<number, number>;
	/** One row: the shortest period among the series' rows. */
	slack: number;
	durationMs?: number;
}

/**
 * Places each row on its chart point. With `latticeMs` (the chart's render
 * bucket), a bucketed row keeps its own bucket unless the lattice is coarser,
 * and any other row moves to the nearest lattice point, where the window fold
 * would put it. Without it, a stored row stays put and is a rate over its own
 * period, as before. `null` rows stay `null`.
 */
export function placeRateRows(
	rows: readonly (RateRow | null)[],
	window: TimeRange | undefined,
	latticeMs: number | undefined,
): (RatePoint | null)[] {
	const lattice = typeof latticeMs === 'number' && Number.isFinite(latticeMs) && latticeMs > 0 ? latticeMs : undefined;
	// x → node → series
	const coverages = new Map<number, Map<string, Map<RateRow['series'], Coverage>>>();
	const placed: ({ x: number; coverage: Coverage } | null)[] = [];
	for (const row of rows) {
		const span = row && spanOf(row, lattice);
		if (!row || !span) {
			placed.push(null);
			continue;
		}
		let byNode = coverages.get(span.x);
		if (!byNode) {
			byNode = new Map();
			coverages.set(span.x, byNode);
		}
		let bySeries = byNode.get(row.node);
		if (!bySeries) {
			bySeries = new Map();
			byNode.set(row.node, bySeries);
		}
		let coverage = bySeries.get(row.series);
		if (!coverage) {
			coverage = { start: span.start, end: span.end, claims: new Map(), slack: row.period };
			bySeries.set(row.series, coverage);
		}
		const claim = row.rows * row.period;
		coverage.claims.set(span.slot, Math.max(coverage.claims.get(span.slot) ?? 0, claim));
		coverage.slack = Math.min(coverage.slack, row.period);
		placed.push({ x: span.x, coverage });
	}

	return rows.map((row, i) => {
		if (!row) { return null; }
		const at = placed[i];
		if (!at) { return { x: row.time, durationMs: row.period * row.rows }; }
		at.coverage.durationMs ??= durationOf(at.coverage, window);
		return { x: at.x, durationMs: at.coverage.durationMs };
	});
}

interface Span {
	x: number;
	start: number;
	end: number;
	slot: number;
}

function spanOf(row: RateRow, lattice: number | undefined): Span | null {
	if (row.bucketMs !== undefined && (lattice === undefined || row.bucketMs >= lattice)) {
		return { x: row.time, start: row.time, end: row.time + row.bucketMs, slot: row.time };
	}
	if (lattice === undefined) { return null; }
	const slot = row.bucketMs === undefined ? Math.round(row.time / row.period) * row.period : row.time;
	const x = Math.round(slot / lattice) * lattice;
	return { x, start: x - lattice / 2, end: x + lattice / 2, slot };
}

function durationOf({ start, end, claims, slack }: Coverage, window: TimeRange | undefined): number {
	let covered = 0;
	for (const claim of claims.values()) { covered += claim; }
	const span = (window ? Math.min(end, window.endTime) : end) - (window ? Math.max(start, window.startTime) : start);
	return covered < span - slack ? span : covered;
}
