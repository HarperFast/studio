import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { isBucketedRow } from '@/integrations/api/instance/status/getAnalytics';
import { useMemo } from 'react';
import type { AnalyticsDataPoint, TimeRange } from '../types/analytics';
import { useAnalyticsRecords } from './useAnalyticsRecords';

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

export interface NewestRows {
	/** Raw rows from `span`, or null when the window's own rows already hold the
	 *  newest readings, while the first fetch is in flight, or when it failed.
	 *  On null the caller reads its window rows, as it would on older Harper.
	 *  Empty when nothing was recorded in `span`: the caller then falls back
	 *  to the newest bucket the same way. */
	rows: AnalyticsDataPoint[] | null;
	/** The first fetch is in flight: show a skeleton rather than the newest
	 *  bucket's average, which would change once the rows arrive. */
	isLoading: boolean;
	span: TimeRange;
}

/** Raw rows for the newest stretch of a window whose rows Harper bucketed.
 *  Runs only when `windowRows` show folding, so on older Harper (and for 1
 *  minute buckets) it adds no request. Otherwise it is one small POST per
 *  window slide, sharing the analytics query-key prefix, so StatusTabs'
 *  in-flight refresh guard covers it. */
export function useNewestRows({
	metric,
	window,
	bucketMs,
	instanceParams,
	windowRows,
}: {
	metric: string;
	window: TimeRange;
	bucketMs: number;
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig;
	windowRows: readonly AnalyticsDataPoint[];
}): NewestRows {
	const needed = useMemo(() => hasFoldedRows(windowRows, bucketMs), [windowRows, bucketMs]);
	// Memoized so consumers can key their own memos on `span`.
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
	});
	if (!needed || newest.isError) { return { rows: null, isLoading: false, span }; }
	if (newest.isLoading) { return { rows: null, isLoading: true, span }; }
	return { rows: newest.data, isLoading: false, span };
}
