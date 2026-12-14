import {
	describeSlot,
	describeVersions,
	formatMonth,
	formatUtc,
	fromUtcInputValue,
	toUtcInputValue,
} from '@/features/upgrades/format';
import { describe, expect, it } from 'vitest';

describe('upgrade formatting', () => {
	it('shows and reads dates in UTC, whatever the browser zone', () => {
		expect(formatUtc('2026-12-08T15:00:00.000Z')).toBe('Tue, Dec 8, 2026, 15:00 UTC');
		expect(toUtcInputValue('2026-12-08T15:00:00.000Z')).toBe('2026-12-08T15:00');
		expect(fromUtcInputValue('2026-12-08T15:00')).toBe('2026-12-08T15:00:00.000Z');
		expect(fromUtcInputValue('2026-12-08T15:00:30')).toBe('2026-12-08T15:00:30.000Z');
	});

	it('reads nothing from an unreadable date', () => {
		expect(formatUtc(null)).toBe('—');
		expect(formatUtc('soon')).toBe('—');
		expect(toUtcInputValue('soon')).toBe('');
		expect(fromUtcInputValue('')).toBeNull();
		expect(fromUtcInputValue('2026-13-45T99:00')).toBeNull();
	});

	it('describes the slot, a month and a version change', () => {
		expect(describeSlot({ week: 4, weekday: 1, startHourUtc: 9, offHours: false })).toBe(
			'the fourth Monday of each month, 09:00 UTC',
		);
		expect(formatMonth('2027-01')).toBe('January 2027');
		expect(describeVersions({ fromVersion: '5.6.1', toVersion: '5.6.2' })).toBe('5.6.1 → 5.6.2');
		expect(describeVersions({ fromVersion: '5.6.1', toVersion: null })).toBe('5.6.1');
	});
});
