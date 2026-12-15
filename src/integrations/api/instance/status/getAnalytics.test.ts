import type { AnalyticsDataPoint } from '@/features/instance/status/analytics/types/analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coarserBucketMs, foldedRowCount, getRawAnalytics, MAX_ROWS } from './getAnalytics';

const MIN = 60_000;
const HOUR = 60 * MIN;

interface Body {
	bucket_ms?: number;
}

/** One row per bucket over `count` buckets, oldest first, as Harper 5.5 sends. */
function bucketed(count: number, bucketMs: number): AnalyticsDataPoint[] {
	return Array.from({ length: count }, (_, i) => ({
		id: i * bucketMs,
		time: i * bucketMs + bucketMs - MIN,
		node: 'n1',
		bucketRows: bucketMs / MIN,
	}));
}

/** Stored rows from a build that ignores `bucket_ms`. */
function raw(count: number): AnalyticsDataPoint[] {
	return Array.from({ length: count }, (_, i) => ({ id: i * MIN + 7, time: i * MIN + 7, node: 'n1' }));
}

function client(respond: (body: Body) => AnalyticsDataPoint[]) {
	const post = vi.fn(async (_url: string, body: Body) => ({ data: respond(body) }));
	return {
		post,
		params: {
			instanceClient: { post } as never,
			entityId: 'inst-A' as never,
			entityType: 'instance' as const,
		},
	};
}

const fetch = (params: ReturnType<typeof client>['params'], bucketMs?: number) =>
	getRawAnalytics({ metric: 'table-size', startTime: 0, endTime: 1, instanceParams: params, bucketMs });

beforeEach(() => {
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe('getRawAnalytics row cap', () => {
	it('fetches a bucketed response that overflows again at a coarser bucket, keeping the whole window', async () => {
		const { post, params } = client((body) =>
			body.bucket_ms === MIN ? bucketed(MAX_ROWS + 1, MIN) : bucketed(MAX_ROWS / 2 + 1, body.bucket_ms!)
		);
		const rows = await fetch(params, MIN);

		expect(post.mock.calls.map(([, body]) => body.bucket_ms)).toEqual([MIN, 2 * MIN]);
		expect(rows).toHaveLength(MAX_ROWS / 2 + 1);
		// The oldest bucket survives, placed at its start.
		expect(rows[0]).toMatchObject({ id: 0, time: 0 });
	});

	it('keeps the newest rows of a raw response and asks for nothing coarser', async () => {
		const { post, params } = client(() => raw(MAX_ROWS + 10));
		const rows = await fetch(params, MIN);

		expect(post).toHaveBeenCalledTimes(1);
		expect(rows).toHaveLength(MAX_ROWS);
		expect(rows[0].id).toBe(10 * MIN + 7);
	});

	it('places every row it keeps when even the coarser bucket overflows', async () => {
		// Still too long at the coarser bucket: the trim must not leave rows unplaced.
		const { params } = client((body) => bucketed(MAX_ROWS + 5, body.bucket_ms!));
		const rows = await fetch(params, MIN);

		expect(rows).toHaveLength(MAX_ROWS);
		for (const row of [rows[0], rows[rows.length - 1]]) {
			expect(row.time).toBe(row.id);
		}
	});
});

describe('coarserBucketMs', () => {
	it('picks the smallest listed size that fits and stays on the drawn lattice', () => {
		expect(coarserBucketMs(MIN, MAX_ROWS + 1)).toBe(2 * MIN);
		expect(coarserBucketMs(MIN, 3 * MAX_ROWS)).toBe(5 * MIN);
		expect(coarserBucketMs(2 * HOUR, MAX_ROWS + 1)).toBe(4 * HOUR);
		// 8 h is not listed; 12 h is the next listed multiple of 4 h.
		expect(coarserBucketMs(4 * HOUR, MAX_ROWS + 1)).toBe(12 * HOUR);
		// Past the longest listed size it is the needed multiple itself.
		expect(coarserBucketMs(24 * HOUR, MAX_ROWS + 1)).toBe(48 * HOUR);
	});
});

describe('foldedRowCount', () => {
	it('is bucketRows for a bucketed row and 1 otherwise', () => {
		expect(foldedRowCount({ time: 0, node: 'a', bucketRows: 10 })).toBe(10);
		expect(foldedRowCount({ time: 0, node: 'a' })).toBe(1);
		expect(foldedRowCount({ time: 0, node: 'a', bucketRows: 0 })).toBe(1);
		expect(foldedRowCount({ time: 0, node: 'a', bucketRows: Number.NaN })).toBe(1);
	});
});
