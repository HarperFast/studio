import { describe, expect, it } from 'vitest';
import { STATUS_SEARCH_DEFAULTS, validateStatusSearch } from './statusSearch';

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
