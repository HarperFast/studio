import { describe, expect, it } from 'vitest';
import {
	customRangeOf,
	STATUS_SEARCH_DEFAULTS,
	type StatusSearch,
	validateStatusSearch,
	withCustomRange,
	withPreset,
} from './statusSearch';

describe('validateStatusSearch', () => {
	it('passes through valid values', () => {
		expect(
			validateStatusSearch({ tab: 'traffic', range: '6h', bucket: 300_000, refresh: 30_000, jobsRefresh: 300_000 }),
		).toEqual({
			tab: 'traffic',
			range: '6h',
			bucket: 300_000,
			refresh: 30_000,
			jobsRefresh: 300_000,
		});
	});

	it('keeps a bucket only when the range offers it', () => {
		// 1 minute is a 6h resolution but not a 7d one; a stale deep link from
		// another range falls back to the range's default (0).
		expect(validateStatusSearch({ range: '6h', bucket: 60_000 }).bucket).toBe(60_000);
		expect(validateStatusSearch({ range: '7d', bucket: 60_000 }).bucket).toBe(0);
		expect(validateStatusSearch({ range: '7d', bucket: '900000' }).bucket).toBe(900_000);
		expect(validateStatusSearch({ range: '7d', bucket: 'soon' }).bucket).toBe(0);
		expect(validateStatusSearch({ range: '7d', bucket: '' }).bucket).toBe(0);
	});

	it('reads anything but a number or a numeric string as a missing value', () => {
		// The router parses search params as JSON, so a hand-made link can carry
		// an object whose toString is not callable; Number() of it throws.
		const hostile = { toString: null, valueOf: null };
		expect(validateStatusSearch({ range: '7d', bucket: hostile }).bucket).toBe(0);
		expect(validateStatusSearch({ range: '7d', refresh: hostile }).refresh).toBe(STATUS_SEARCH_DEFAULTS.refresh);
		expect(validateStatusSearch({ range: '7d', bucket: [900_000] }).bucket).toBe(0);
	});

	it("stores the range's default bucket as 0, so it stays out of the URL", () => {
		expect(validateStatusSearch({ range: '7d', bucket: 3_600_000 }).bucket).toBe(0);
	});

	it('falls back to defaults for missing values', () => {
		expect(validateStatusSearch({})).toEqual(STATUS_SEARCH_DEFAULTS);
	});

	it('falls back to defaults for invalid values', () => {
		expect(validateStatusSearch({ tab: 'garbage', range: '999y', refresh: 1234, jobsRefresh: 1234 })).toEqual(
			STATUS_SEARCH_DEFAULTS,
		);
	});

	it("defaults the charts' auto-refresh to 60s and Jobs' to off", () => {
		const { refresh, jobsRefresh } = validateStatusSearch({});
		expect(refresh).toBe(60_000);
		expect(jobsRefresh).toBe(0);
	});

	it('reads each tab kind its own interval, so neither choice turns the other on', () => {
		expect(validateStatusSearch({ refresh: 30_000 }).jobsRefresh).toBe(0);
		expect(validateStatusSearch({ jobsRefresh: 30_000 }).refresh).toBe(60_000);
	});

	it('coerces a string refresh (URL-sourced) to its numeric option', () => {
		expect(validateStatusSearch({ refresh: '30000' }).refresh).toBe(30_000);
		expect(validateStatusSearch({ jobsRefresh: '30000' }).jobsRefresh).toBe(30_000);
	});

	it('treats an empty-string refresh as missing, not as 0/Off', () => {
		expect(validateStatusSearch({ refresh: '' }).refresh).toBe(STATUS_SEARCH_DEFAULTS.refresh);
		expect(validateStatusSearch({ jobsRefresh: '' }).jobsRefresh).toBe(STATUS_SEARCH_DEFAULTS.jobsRefresh);
	});

	it('keeps refresh=0 (auto-refresh off) instead of defaulting it', () => {
		expect(validateStatusSearch({ refresh: 0 }).refresh).toBe(0);
		expect(validateStatusSearch({ refresh: '0' }).refresh).toBe(0);
	});
});

describe('a custom range', () => {
	const HOUR = 3_600_000;
	const start = Date.UTC(2026, 11, 22, 14);
	const end = start + 2 * HOUR;

	it('keeps a valid range and its bounds', () => {
		const search = validateStatusSearch({ range: 'custom', start, end });
		expect(search).toEqual({ ...STATUS_SEARCH_DEFAULTS, range: 'custom', start, end });
		expect(customRangeOf(search)).toEqual({ startTime: start, endTime: end });
	});

	it('reads bounds given as strings', () => {
		expect(validateStatusSearch({ range: 'custom', start: String(start), end: String(end) }))
			.toMatchObject({ range: 'custom', start, end });
	});

	it.each([
		['no bounds', {}],
		['one bound', { start }],
		['an end before the start', { start: end, end: start }],
		['no length', { start, end: start }],
		['more than 30 days', { start, end: start + 30 * 24 * HOUR + 1 }],
		['bounds that are not numbers', { start: 'tuesday', end: { toString: null } }],
	])('falls back to the default preset for %s', (_name, bounds) => {
		expect(validateStatusSearch({ range: 'custom', ...bounds })).toEqual(STATUS_SEARCH_DEFAULTS);
	});

	it('reads a range that ends in the future the same way whatever the time', () => {
		const later = Date.now() + 365 * 24 * HOUR;
		expect(validateStatusSearch({ range: 'custom', start: later, end: later + HOUR }))
			.toMatchObject({ range: 'custom', start: later, end: later + HOUR });
	});

	it('drops the bounds when a preset is picked', () => {
		const search = validateStatusSearch({ range: '7d', start, end });
		expect(search).not.toHaveProperty('start');
		expect(search).not.toHaveProperty('end');
		expect(customRangeOf(search)).toBeNull();
	});

	it("keeps a bucket only when the range's length offers it", () => {
		const bucketFor = (bucket: number) => validateStatusSearch({ range: 'custom', start, end, bucket }).bucket;
		expect(bucketFor(5 * 60_000)).toBe(5 * 60_000);
		// 1 minute is what a two hour range starts at, and 1 hour would leave it two points.
		expect(bucketFor(60_000)).toBe(0);
		expect(bucketFor(HOUR)).toBe(0);
	});

	it('leaves the tab and both auto-refresh choices alone on the way in and out', () => {
		const from: StatusSearch = { tab: 'traffic', range: '7d', bucket: 900_000, refresh: 30_000, jobsRefresh: 300_000 };
		const custom = withCustomRange(from, { startTime: start, endTime: end });
		expect(custom).toStrictEqual({
			tab: 'traffic',
			range: 'custom',
			start,
			end,
			bucket: 0,
			refresh: 30_000,
			jobsRefresh: 300_000,
		});
		expect(withPreset(custom, '7d', 900_000)).toStrictEqual(from);
		expect(withPreset(custom, '7d').bucket).toBe(0);
	});
});
