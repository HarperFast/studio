import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import type { AnalyticsDataPoint } from '@/features/instance/status/analytics/types/analytics';
import { queryOptions } from '@tanstack/react-query';

// Analytics query feeding the spec-driven pipeline. Returns rows verbatim
// (typed as AnalyticsDataPoint) so each spec's own `timestamp:` field decides
// which column drives the x-axis. Query key is instance-scoped so cross-instance
// studio tabs don't collide in React Query's cache.

export interface AnalyticsCondition {
	attribute: string;
	value: string | number | boolean;
	comparator?: string;
}

interface GetRawAnalyticsRequest {
	operation: 'get_analytics';
	metric: string;
	start_time: number;
	end_time: number;
	conditions?: AnalyticsCondition[];
	/** Bucket size in milliseconds. Harper 5.5 and later fold the stored rows
	 *  into one row per bucket, node and series (HarperFast/harper#5181);
	 *  older builds ignore the field and return every stored row, which the
	 *  pipeline then folds client-side (the row cap below is the backstop). */
	bucket_ms?: number;
}

interface GetRawAnalyticsParams {
	metric: string;
	startTime: number;
	endTime: number;
	conditions?: AnalyticsCondition[];
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig;
	bucketMs?: number;
}

/** Worst-case row payload before we cap. With 5 nodes × 50 tables × 30d × 1m
 *  buckets we'd exceed this in seconds. The cap is a defensive truncation —
 *  the user sees a banner explaining that the window was widened past the
 *  server's downsampling capability. */
const MAX_ROWS = 50_000;

export const ANALYTICS_QUERY_KEY_PREFIX = 'get_analytics_raw' as const;

export function getRawAnalyticsQueryOptions(params: GetRawAnalyticsParams) {
	const {
		metric,
		startTime,
		endTime,
		conditions,
		instanceParams,
		bucketMs,
	} = params;
	const instanceId = instanceParams.entityId;
	return queryOptions({
		queryKey: [
			ANALYTICS_QUERY_KEY_PREFIX,
			instanceId,
			metric,
			startTime,
			endTime,
			bucketMs ?? null,
			conditions ?? null,
		] as const,
		queryFn: () => getRawAnalytics(params),
	});
}

/** Whether Harper bucketed `row`: it carries `bucketRows`, and its `id` is a
 *  bucket start (a multiple of `bucketMs`). Rows from a build that ignored
 *  `bucket_ms` have no `bucketRows`. */
export function isBucketedRow(row: AnalyticsDataPoint, bucketMs: number): boolean {
	return typeof row.bucketRows === 'number'
		&& typeof row.id === 'number'
		&& Number.isFinite(row.id)
		&& row.id % bucketMs === 0;
}

/**
 * Moves each row Harper bucketed to its bucket's start.
 *
 * A bucketed row's `id` is the bucket start (a multiple of `bucket_ms`), and it
 * carries `bucketRows`; its `time` is the newest folded row's, which differs by
 * node and, in the window's newest bucket, can round onto the previous bucket's
 * label. Placing every row at `id` puts one bucket's rows from every node on the
 * same x, the lattice the pipeline draws on. Rows from a build that ignored
 * `bucket_ms` have no `bucketRows` and are returned untouched.
 */
export function placeBucketedRows(rows: AnalyticsDataPoint[], bucketMs: number): AnalyticsDataPoint[] {
	const isBucketed = (row: AnalyticsDataPoint) => isBucketedRow(row, bucketMs);
	if (!rows.some(isBucketed)) { return rows; }
	return rows.map((row) => (isBucketed(row) ? { ...row, time: row.id as number } : row));
}

export async function getRawAnalytics({
	metric,
	startTime,
	endTime,
	conditions,
	instanceParams,
	bucketMs,
}: GetRawAnalyticsParams) {
	const req: GetRawAnalyticsRequest = {
		operation: 'get_analytics',
		metric,
		start_time: startTime,
		end_time: endTime,
	};
	if (conditions && conditions.length > 0) {
		req.conditions = conditions;
	}
	if (bucketMs && bucketMs > 0) {
		req.bucket_ms = bucketMs;
	}
	const { data: response } = await instanceParams.instanceClient.post<AnalyticsDataPoint[]>('/', req);
	const data = req.bucket_ms ? placeBucketedRows(response, req.bucket_ms) : response;
	if (data.length > MAX_ROWS) {
		// Tail-keep: Harper returns ascending-time, so trimming the head
		// preserves the most-recent buckets the user actually cares
		// about and drops the oldest.
		console.warn('[analytics] response exceeded row cap; truncating oldest', {
			metric,
			rows: data.length,
			cap: MAX_ROWS,
			dropped: data.length - MAX_ROWS,
		});
		return data.slice(-MAX_ROWS);
	}
	return data;
}
