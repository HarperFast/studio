import type { AnalyticsDataPoint } from '@/features/instance/status/analytics/types/analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ANALYTICS_QUERY_KEY_PREFIX,
	analyticsKeyWindow,
	coarserBucketMs,
	foldedRowCount,
	getRawAnalytics,
	getRawAnalyticsQueryOptions,
	MAX_ROWS,
	predatesGetAnalytics,
} from './getAnalytics';

const MIN = 60_000;
const HOUR = 60 * MIN;

interface Body {
	bucket_ms?: number;
}

/** `count` rows, `nodes` to a bucket, oldest first, as Harper 5.5 sends. */
function bucketed(count: number, bucketMs: number, nodes = 1): AnalyticsDataPoint[] {
	return Array.from({ length: count }, (_, i) => {
		const id = Math.floor(i / nodes) * bucketMs;
		return { id, time: id + bucketMs - MIN, node: `n${i % nodes}`, bucketRows: bucketMs / MIN };
	});
}

/** Stored rows from a build that ignores `bucket_ms`. */
function raw(count: number): AnalyticsDataPoint[] {
	return Array.from({ length: count }, (_, i) => ({ id: i * MIN + 7, time: i * MIN + 7, node: 'n1' }));
}

function client(respond: (body: Body) => AnalyticsDataPoint[] | Promise<AnalyticsDataPoint[]>) {
	const post = vi.fn(async (_url: string, body: Body, _config?: { signal?: AbortSignal }) => ({
		data: await respond(body),
	}));
	return {
		post,
		params: {
			instanceClient: { post } as never,
			entityId: 'inst-A' as never,
			entityType: 'instance' as const,
		},
	};
}

const fetch = (params: ReturnType<typeof client>['params'], bucketMs?: number, signal?: AbortSignal) =>
	getRawAnalytics({ metric: 'table-size', startTime: 0, endTime: 1, instanceParams: params, bucketMs }, signal);
const buckets = (post: ReturnType<typeof client>['post']) => post.mock.calls.map(([, body]) => body.bucket_ms);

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

		expect(buckets(post)).toEqual([MIN, 2 * MIN]);
		expect(rows).toHaveLength(MAX_ROWS / 2 + 1);
		// The oldest bucket survives, placed at its start.
		expect(rows[0]).toMatchObject({ id: 0, time: 0, bucketMs: 2 * MIN });
	});

	it('keeps the newest rows of a raw response and asks for nothing coarser', async () => {
		const { post, params } = client(() => raw(MAX_ROWS + 10));
		const rows = await fetch(params, MIN);

		expect(post).toHaveBeenCalledTimes(1);
		expect(rows).toHaveLength(MAX_ROWS);
		expect(rows[0].id).toBe(10 * MIN + 7);
	});

	it('places every row it keeps when even the coarser bucket overflows', async () => {
		const { params } = client((body) => bucketed(MAX_ROWS + 5, body.bucket_ms!));
		const rows = await fetch(params, MIN);

		expect(rows).toHaveLength(MAX_ROWS);
		for (const row of [rows[0], rows[rows.length - 1]]) {
			expect(row.time).toBe(row.id);
		}
	});
});

describe('getRawAnalytics coarser fetches', () => {
	it('steps again while the coarser response is still over the cap', async () => {
		const sizes: Record<number, number> = { [MIN]: 3 * MAX_ROWS, [5 * MIN]: MAX_ROWS + 1, [10 * MIN]: MAX_ROWS / 2 };
		const { post, params } = client((body) => bucketed(sizes[body.bucket_ms!], body.bucket_ms!));
		const rows = await fetch(params, MIN);

		expect(buckets(post)).toEqual([MIN, 5 * MIN, 10 * MIN]);
		expect(rows).toHaveLength(MAX_ROWS / 2);
		expect(rows[0].bucketMs).toBe(10 * MIN);
	});

	it('steps past a coarser bucket that gains nothing, as for series reporting every 2 minutes', async () => {
		const sizes: Record<number, number> = { [MIN]: MAX_ROWS + 10, [2 * MIN]: MAX_ROWS + 10, [10 * MIN]: MAX_ROWS / 5 };
		const { post, params } = client((body) => bucketed(sizes[body.bucket_ms!], body.bucket_ms!));
		const rows = await fetch(params, MIN);

		expect(buckets(post)).toEqual([MIN, 2 * MIN, 10 * MIN]);
		expect(rows).toHaveLength(MAX_ROWS / 5);
	});

	it('gives up after three coarser fetches and keeps whole buckets of the first response', async () => {
		const { post, params } = client((body) => bucketed(MAX_ROWS + 10, body.bucket_ms!));
		const rows = await fetch(params, MIN);

		expect(buckets(post)).toEqual([MIN, 2 * MIN, 10 * MIN, 30 * MIN]);
		expect(rows).toHaveLength(MAX_ROWS);
		expect(rows[1].id).toBe((rows[0].id as number) + MIN);
	});

	it('ignores an empty or malformed coarser response', async () => {
		for (const bad of [[], null]) {
			const { params } = client((body) => (body.bucket_ms === MIN ? bucketed(MAX_ROWS + 10, MIN) : bad as never));
			const rows = await fetch(params, MIN);
			expect(rows).toHaveLength(MAX_ROWS);
		}
	});

	it('keeps the first response when the coarser fetch fails', async () => {
		const { params } = client((body) => {
			if (body.bucket_ms === MIN) { return bucketed(MAX_ROWS + 10, MIN); }
			throw new Error('503');
		});
		const rows = await fetch(params, MIN);

		expect(rows).toHaveLength(MAX_ROWS);
		expect(rows[0]).toMatchObject({ id: 10 * MIN, time: 10 * MIN });
	});

	it('sends no coarser request once the query is cancelled', async () => {
		const controller = new AbortController();
		const { post, params } = client(() => {
			controller.abort();
			return bucketed(MAX_ROWS + 10, MIN);
		});

		await expect(fetch(params, MIN, controller.signal)).rejects.toThrow();
		expect(post).toHaveBeenCalledTimes(1);
		expect(post.mock.calls[0][2]).toEqual({ signal: controller.signal });
	});

	it('trims whole buckets, never part of one', async () => {
		// Three nodes to a bucket: a plain tail-keep of 50,000 would keep two of the
		// oldest bucket's three rows and draw its cluster total short.
		const { params } = client((body) => bucketed(MAX_ROWS + 1, body.bucket_ms!, 3));
		const rows = await fetch(params, MIN);

		expect(rows).toHaveLength(MAX_ROWS - 2);
		expect(rows.slice(0, 3).map((row) => row.id)).toEqual([MIN, MIN, MIN]);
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

describe('predatesGetAnalytics', () => {
	it.each(['4.5.43', '4.4.0', '3.3.0'])('is true for %s', (version) => {
		expect(predatesGetAnalytics(version)).toBe(true);
	});

	it.each(['4.6.0-alpha.1', '4.6.0', '5.4.6', '6.0.0-beta.1', undefined, '', 'nightly'])(
		'is false for %s',
		(version) => {
			expect(predatesGetAnalytics(version)).toBe(false);
		},
	);
});

describe('analyticsKeyWindow', () => {
	it('reads the window from a key getRawAnalyticsQueryOptions built', () => {
		const { queryKey } = getRawAnalyticsQueryOptions({
			metric: 'duration',
			startTime: 1_000,
			endTime: 5_000,
			instanceParams: client(() => []).params,
			bucketMs: MIN,
			conditions: [{ attribute: 'path', value: '/x' }],
		});
		expect(analyticsKeyWindow(queryKey)).toEqual({ startTime: 1_000, endTime: 5_000 });
	});

	it('is null for any other key', () => {
		expect(analyticsKeyWindow(['get_status', 'inst-A', 'duration', 1_000, 5_000])).toBeNull();
		expect(analyticsKeyWindow([ANALYTICS_QUERY_KEY_PREFIX, 'inst-A'])).toBeNull();
	});
});
