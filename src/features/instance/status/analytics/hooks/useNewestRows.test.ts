import { describe, expect, it } from 'vitest';
import type { AnalyticsDataPoint } from '../types/analytics';
import { hasFoldedRows, NEWEST_ROWS_SPAN_MS, newestRowsSpan } from './useNewestRows';

const MIN = 60_000;
const HOUR = 60 * MIN;

const row = (fields: Partial<AnalyticsDataPoint>): AnalyticsDataPoint => ({ time: 0, node: 'n1', ...fields });

describe('hasFoldedRows', () => {
	it('is false for raw rows from Harper that ignores bucket_ms', () => {
		expect(hasFoldedRows([row({ id: 3 * HOUR, time: 3 * HOUR + 7 })], HOUR)).toBe(false);
	});

	it('is false when every bucket holds one stored row', () => {
		expect(hasFoldedRows([row({ id: 2 * MIN, bucketRows: 1 }), row({ id: 3 * MIN, bucketRows: 1 })], MIN)).toBe(false);
	});

	it('is true when some bucket averaged several stored rows', () => {
		expect(hasFoldedRows([row({ id: 2 * HOUR, bucketRows: 1 }), row({ id: 3 * HOUR, bucketRows: 60 })], HOUR)).toBe(
			true,
		);
	});

	it('ignores a bucketRows field on a row that is not on a bucket edge', () => {
		expect(hasFoldedRows([row({ id: 3 * HOUR + 1, bucketRows: 60 })], HOUR)).toBe(false);
	});
});

describe('newestRowsSpan', () => {
	const window = { startTime: 100 * HOUR, endTime: 106 * HOUR };

	it('covers one bucket when it is no wider than the cap', () => {
		expect(newestRowsSpan(window, 10 * MIN)).toEqual({ startTime: window.endTime - 10 * MIN, endTime: window.endTime });
	});

	it('caps the span for wide buckets', () => {
		expect(newestRowsSpan(window, 24 * HOUR)).toEqual({
			startTime: window.endTime - NEWEST_ROWS_SPAN_MS,
			endTime: window.endTime,
		});
	});

	it('stays inside the window', () => {
		const short = { startTime: 0, endTime: 5 * MIN };
		expect(newestRowsSpan(short, HOUR)).toEqual(short);
	});
});
