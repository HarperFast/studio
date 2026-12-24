import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { isBucketedRow } from '@/integrations/api/instance/status/getAnalytics';
import { useMemo, useRef } from 'react';
import type { AnalyticsDataPoint, TimeRange } from '../types/analytics';
import { coversEnough, useAnalyticsRecords } from './useAnalyticsRecords';

// A headline that reads "the value now" (a KPI tile's number, Storage's table
// size snapshot) takes the window's newest point. Harper 5.5 averages the rows
// in each bucket (harper#5181), so with buckets coarser than its write period
// that point is the mean of the newest bucket: up to a day of readings, and a
// partial bucket at that. This hook fetches the raw rows for the newest
// stretch of the window, so the headline can read the newest stored row as it
// did before Harper bucketed.

/** Longest stretch fetched raw. Harper writes the metrics the headlines read
 *  every 60 s by default (`analytics.aggregatePeriod`), so the newest reading
 *  is minutes old unless the metric has had nothing to record, such as a
 *  request metric on an idle instance. */
export const NEWEST_ROWS_SPAN_MS = 15 * 60_000;

/** Whether Harper averaged more than one stored row into some bucket of
 *  `rows`. Only then does the newest bucket differ from the newest reading:
 *  rows from a build that ignores `bucket_ms` are raw, and a bucket no wider
 *  than Harper's write period folds one row into itself. */
export function hasFoldedRows(rows: readonly AnalyticsDataPoint[], bucketMs: number): boolean {
	return rows.some((row) => isBucketedRow(row, bucketMs) && (row.bucketRows as number) > 1);
}

/** The newest stretch of `window` to fetch raw: one bucket, at most
 *  NEWEST_ROWS_SPAN_MS. It covers the newest bucket's readings from its start
 *  up to the window's end whenever the bucket is no wider than the cap. */
export function newestRowsSpan(window: TimeRange, bucketMs: number): TimeRange {
	const span = Math.min(bucketMs, NEWEST_ROWS_SPAN_MS);
	return { startTime: Math.max(window.startTime, window.endTime - span), endTime: window.endTime };
}

interface NewestRows {
	/** Raw rows from `span`, or null when the window's own rows already hold the
	 *  newest readings, while the first fetch is in flight, or when it failed.
	 *  On null the caller reads its window rows, as it would on older Harper.
	 *  Empty when nothing was recorded in `span`: the caller then falls back
	 *  to the newest bucket the same way. */
	rows: AnalyticsDataPoint[] | null;
	/** The fetch for this instance and bucket has not returned yet: show a
	 *  skeleton rather than the newest bucket's average, which would change
	 *  once the rows arrive. */
	isLoading: boolean;
	span: TimeRange;
}

/** Raw rows for the newest stretch of a window whose rows Harper bucketed.
 *  Runs only when `windowRows` show folding, so on older Harper (and for 1
 *  minute buckets) it adds no request. Otherwise it is one small POST per
 *  window slide, sharing the analytics query-key prefix, so StatusTabs'
 *  in-flight refresh guard covers it.
 *
 *  Both reads keep the previous window's rows while the next one loads,
 *  unless they cover under half of it (useAnalyticsRecords). Those
 *  rows decide nothing for another instance or bucket size (rows bucketed at
 *  1 hour still show folding while the 1 minute window is on its way). While
 *  either read is a placeholder this returns its last result: for the same
 *  instance and bucket size, as every panel holds its old rows, and under
 *  the same rule about covering the new window; for a new one, until its
 *  window settles, since the caller still draws the old window or its
 *  skeleton. Then a new one loads. */
export function useNewestRows({
	metric,
	window,
	bucketMs,
	instanceParams,
	windowRows,
	windowRowsSettled,
	windowRowsFailed,
}: {
	metric: string;
	window: TimeRange;
	bucketMs: number;
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig;
	windowRows: readonly AnalyticsDataPoint[];
	/** True once `windowRows` are this window's own loaded rows. */
	windowRowsSettled: boolean;
	/** The caller has an error to show, which a loading result from here would cover. */
	windowRowsFailed: boolean;
}): NewestRows {
	const scope = `${String(instanceParams.entityId)}:${bucketMs}`;
	const folded = useMemo(() => hasFoldedRows(windowRows, bucketMs), [windowRows, bucketMs]);
	const decision = useRef<{ scope: string; needed: boolean } | null>(null);
	if (windowRowsSettled) { decision.current = { scope, needed: folded }; }
	const decided = decision.current?.scope === scope;
	const needed = decided && (decision.current?.needed ?? false);
	const span = useMemo(
		() => newestRowsSpan({ startTime: window.startTime, endTime: window.endTime }, bucketMs),
		[window.startTime, window.endTime, bucketMs],
	);
	const newest = useAnalyticsRecords({
		metric,
		startTime: span.startTime,
		endTime: span.endTime,
		instanceParams,
		enabled: needed,
		optional: true,
	});
	const last = useRef<{ scope: string; window: TimeRange; result: NewestRows } | null>(null);
	const idle: NewestRows = { rows: null, isLoading: false, span };
	if (windowRowsFailed) { return idle; }
	if (!decided) { return last.current?.result ?? idle; }
	let result: NewestRows;
	if (!needed || newest.isError) {
		result = idle;
	} else if (!windowRowsSettled || newest.isLoading || newest.isPlaceholderData) {
		// A custom range can be on another day, whose newest reading says nothing about this one.
		const held = last.current?.scope === scope && coversEnough(last.current.window, window)
			? last.current.result
			: null;
		if (held && (held.rows !== null || held.isLoading)) { return held; }
		result = { rows: null, isLoading: true, span };
	} else {
		result = { rows: newest.data, isLoading: false, span };
	}
	last.current = { scope, window, result };
	return result;
}
