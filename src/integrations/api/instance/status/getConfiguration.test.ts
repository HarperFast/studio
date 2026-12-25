import { describe, expect, it } from 'vitest';
import { readAnalyticsOff } from './getConfiguration';

describe('readAnalyticsOff', () => {
	it.each([-1, 0])('is off at %i', (aggregatePeriod) => {
		expect(readAnalyticsOff({ analytics: { aggregatePeriod } })).toEqual({ aggregatePeriod });
	});

	it('is off at a quoted "-1", which Harper treats as the number', () => {
		expect(readAnalyticsOff({ analytics: { aggregatePeriod: '-1' } })).toEqual({ aggregatePeriod: -1 });
	});

	it('is off when the section leaves the period out or empty', () => {
		expect(readAnalyticsOff({ analytics: {} })).toEqual({ aggregatePeriod: undefined });
		expect(readAnalyticsOff({ analytics: { aggregatePeriod: null } })).toEqual({ aggregatePeriod: undefined });
	});

	it.each([
		['a period above 0', { analytics: { aggregatePeriod: 60 } }],
		['a quoted period above 0', { analytics: { aggregatePeriod: '60' } }],
		['no analytics section, which Harper adds at its next start', {}],
		['an empty section', { analytics: null }],
		['a period Studio cannot read', { analytics: { aggregatePeriod: 'often' } }],
	])('makes no claim for %s', (_name, configuration) => {
		expect(readAnalyticsOff(configuration)).toBeUndefined();
	});
});
