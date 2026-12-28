import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { BUCKET_SIZES } from '@/features/instance/status/analytics/context/timePresets';
import type { AnalyticsDataPoint, TimeRange } from '@/features/instance/status/analytics/types/analytics';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { type QueryKey, queryOptions } from '@tanstack/react-query';
import { AxiosError } from 'axios';

// Analytics query feeding the spec-driven pipeline. Returns rows as Harper sent
// them, except that a row Harper bucketed moves to its bucket's start
// (placeBucketedRows); each spec's own `timestamp:` field decides which column
// drives the x-axis. Query key is instance-scoped so cross-instance studio tabs
// don't collide in React Query's cache.

/** The first tagged Harper with `get_analytics`; an older one answers 400, "Operation 'get_analytics' not found". */
const GET_ANALYTICS_MIN_VERSION = '4.6.0-alpha.1';

/** An unknown version isn't treated as old, because that would hide the charts from a Harper that has them. */
export function predatesGetAnalytics(harperVersion: string | undefined): boolean {
	return !!harperVersion
		&& wasAReleasedBeforeB(harperVersion, GET_ANALYTICS_MIN_VERSION)
		&& !wasAReleasedBeforeB(GET_ANALYTICS_MIN_VERSION, harperVersion);
}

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

/** Most rows one query keeps. A bucketed response over it is fetched again at
 *  a coarser bucket, so the whole window still shows; Harper before 5.5
 *  returns raw rows whatever the bucket, and those keep only the newest. */
export const MAX_ROWS = 50_000;

/** Coarser fetches after an oversized response: each scans the whole window. */
const MAX_COARSER_FETCHES = 3;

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
		queryFn: ({ signal }) => getRawAnalytics(params, signal),
	});
}

export function analyticsKeyWindow(queryKey: QueryKey): TimeRange | null {
	const [prefix, , , startTime, endTime] = queryKey;
	if (prefix !== ANALYTICS_QUERY_KEY_PREFIX || typeof startTime !== 'number' || typeof endTime !== 'number') {
		return null;
	}
	return { startTime, endTime };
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

/** Stored rows that `row` stands for: `bucketRows` when Harper bucketed it,
 *  otherwise 1. A bucketed row is the mean of those rows, so its per-period
 *  `count`, `total` or other amount times this is the bucket's total: the
 *  weight a count-weighted mean, an error ratio or a confidence gate needs, and
 *  the amount a rate divides by the time its chart point covers. */
export function foldedRowCount(row: AnalyticsDataPoint): number {
	const rows = row.bucketRows;
	return typeof rows === 'number' && Number.isFinite(rows) && rows > 0 ? rows : 1;
}

/** Bucket to fetch again at when `rowCount` bucketed rows overflow MAX_ROWS:
 *  rows scale with the number of buckets, and a multiple of `bucketMs` keeps
 *  every row on the lattice the charts draw at `bucketMs`. */
export function coarserBucketMs(bucketMs: number, rowCount: number): number {
	const needed = bucketMs * Math.ceil(rowCount / MAX_ROWS);
	return BUCKET_SIZES.find((size) => size >= needed && size % bucketMs === 0) ?? needed;
}

/**
 * Moves each row Harper bucketed to its bucket's start, and stamps the bucket
 * size on it as `bucketMs`: a response fetched coarser than the pick is drawn
 * at the size it came back at, and a rate is taken over that bucket.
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
	return rows.map((row) => (isBucketed(row) ? { ...row, time: row.id as number, bucketMs } : row));
}

/** The newest `limit` rows (they arrive oldest first) without keeping part of
 *  a bucket, whose cluster total would then miss some nodes. */
function keepNewestRows(rows: AnalyticsDataPoint[], limit: number): AnalyticsDataPoint[] {
	let start = rows.length - limit;
	const cut = rows[start].id;
	if (typeof cut === 'number' && rows[start - 1]?.id === cut) {
		while (start < rows.length && rows[start].id === cut) { start++; }
	}
	return start < rows.length ? rows.slice(start) : rows.slice(-limit);
}

export async function getRawAnalytics({
	metric,
	startTime,
	endTime,
	conditions,
	instanceParams,
	bucketMs,
}: GetRawAnalyticsParams, signal?: AbortSignal) {
	const req: GetRawAnalyticsRequest = {
		operation: 'get_analytics',
		metric,
		start_time: startTime,
		end_time: endTime,
	};
	if (conditions && conditions.length > 0) {
		req.conditions = conditions;
	}
	const post = async (bucket: number | undefined) => {
		const body = bucket ? { ...req, bucket_ms: bucket } : req;
		const { data } = await instanceParams.instanceClient.post<AnalyticsDataPoint[]>(
			'/',
			body,
			signal ? { signal } : undefined,
		);
		return data;
	};
	let bucket = bucketMs && bucketMs > 0 ? bucketMs : undefined;
	let rows = await post(bucket);
	// A series shrinks with the bucket count only where it fills its buckets, so
	// a sparse response can need several steps, and one may gain nothing.
	const firstBucket = bucket;
	if (firstBucket && rows.length > MAX_ROWS && rows.some((row) => isBucketedRow(row, firstBucket))) {
		let tried = firstBucket;
		for (let attempt = 0; attempt < MAX_COARSER_FETCHES && rows.length > MAX_ROWS; attempt++) {
			signal?.throwIfAborted();
			tried = coarserBucketMs(tried, rows.length);
			console.warn('[analytics] response exceeded row cap; fetching a coarser bucket', {
				metric,
				rows: rows.length,
				cap: MAX_ROWS,
				bucketMs: bucket,
				coarserBucketMs: tried,
			});
			let coarserRows: unknown;
			try {
				coarserRows = await post(tried);
			} catch (error) {
				if (signal?.aborted) { throw error; }
				console.warn('[analytics] coarser fetch failed; keeping the response already read', {
					metric,
					status: error instanceof AxiosError ? error.response?.status : undefined,
					code: error instanceof AxiosError ? error.code : undefined,
				});
				break;
			}
			if (Array.isArray(coarserRows) && coarserRows.length > 0 && coarserRows.length < rows.length) {
				bucket = tried;
				rows = coarserRows;
			}
		}
	}
	if (rows.length > MAX_ROWS) {
		console.warn('[analytics] response exceeded row cap; truncating oldest', {
			metric,
			rows: rows.length,
			cap: MAX_ROWS,
		});
		rows = keepNewestRows(rows, MAX_ROWS);
	}
	signal?.throwIfAborted();
	return bucket ? placeBucketedRows(rows, bucket) : rows;
}
