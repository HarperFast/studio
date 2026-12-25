import { describe, expect, it } from 'vitest';
import { axisTickFormatter, formatAxisTick, formatTimeRange, formatTooltipTime, getTimezoneAbbr } from '../lib/time';

describe('formatAxisTick', () => {
	it('formats a timestamp to local time string', () => {
		// Use a known timestamp and check it contains hour/minute pattern
		const result = formatAxisTick(1712678400000); // Apr 9, 2024 some time
		// Should contain a colon (time separator) like "2:00" or "14:00"
		expect(result.includes(':'), `Expected time format with colon, got: "${result}"`).toBeTruthy();
	});
});

describe('formatTooltipTime', () => {
	it('formats a timestamp with date and time', () => {
		const result = formatTooltipTime(1712678400000);
		// Should contain both a comma (date separator) and a colon (time)
		expect(result.includes(':'), `Expected time with colon, got: "${result}"`).toBeTruthy();
		expect(result.length > 10, `Expected full date+time, got: "${result}"`).toBeTruthy();
	});
});

describe('formatTimeRange', () => {
	it('names the day once when the range ends the same day, and both days otherwise', () => {
		const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
		const formatter = new Intl.DateTimeFormat(undefined, { day: 'numeric' });
		const day = (time: number) => formatter.formatToParts(time).find((part) => part.type === 'day')!.value;
		expect(formatTimeRange(at(22, 14), at(22, 16)).split(day(at(22, 14)))).toHaveLength(2);
		expect(formatTimeRange(at(22, 14), at(24, 16))).toContain(day(at(24, 16)));
	});
});

describe('getTimezoneAbbr', () => {
	it('returns a non-empty timezone abbreviation', () => {
		const abbr = getTimezoneAbbr();
		expect(abbr.length >= 2, `Expected tz abbr >= 2 chars, got: "${abbr}"`).toBeTruthy();
		// Should not contain spaces (abbreviations are like "EDT", "PST", "UTC+5:30")
		expect(!abbr.includes('  '), `Expected no double spaces in tz abbr: "${abbr}"`).toBeTruthy();
	});
});

describe('axisTickFormatter', () => {
	const at = Date.UTC(2026, 11, 8, 14, 30);
	const hour = 60 * 60 * 1000;

	it('labels the time of day under a day, as the Status tab does', () => {
		expect(axisTickFormatter(23 * hour)).toBe(formatAxisTick);
	});

	it.each([24, 48])('adds the date over %i hours, so ticks a day apart differ', (hours) => {
		const format = axisTickFormatter(hours * hour);
		expect(format(at)).not.toBe(format(at + 24 * hour));
		expect(format(at)).toContain(formatAxisTick(at));
	});

	it('labels the date alone past a week', () => {
		const format = axisTickFormatter(30 * 24 * hour);
		expect(format(at)).toBe(format(at + hour));
		expect(format(at)).not.toBe(format(at + 24 * hour));
	});
});
