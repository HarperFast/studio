import { describe, expect, it, vi } from 'vitest';
import {
	formatOffset,
	formatZonedDate,
	formatZonedDateTime,
	formatZonedDateTimeLines,
	formatZonedTimeOfDay,
	offsetMinutes,
	resolveWallTime,
	zonedWallTime,
} from './zonedTime';

const NEW_YORK = 'America/New_York';

describe('resolveWallTime', () => {
	it('resolves an ordinary wall time to the one instant it names', () => {
		expect(resolveWallTime('2027-02-16T09:00', NEW_YORK)).toEqual({
			kind: 'exact',
			instant: Date.parse('2027-02-16T14:00:00Z'),
		});
		expect(resolveWallTime('2027-07-01T09:00', NEW_YORK)).toEqual({
			kind: 'exact',
			instant: Date.parse('2027-07-01T13:00:00Z'),
		});
	});

	// New York springs forward at 2:00 AM on 2027-03-14: 2:00–2:59 never happen.
	it('rejects a wall time the clocks skip rather than shifting it', () => {
		expect(resolveWallTime('2027-03-14T02:30', NEW_YORK)).toEqual({ kind: 'gap' });
		expect(resolveWallTime('2027-03-14T02:00', NEW_YORK)).toEqual({ kind: 'gap' });
		expect(resolveWallTime('2027-03-14T01:59', NEW_YORK)).toEqual({
			kind: 'exact',
			instant: Date.parse('2027-03-14T06:59:00Z'),
		});
		expect(resolveWallTime('2027-03-14T03:00', NEW_YORK)).toEqual({
			kind: 'exact',
			instant: Date.parse('2027-03-14T07:00:00Z'),
		});
	});

	// New York falls back at 2:00 AM on 2027-11-07: 1:00–1:59 happen twice.
	it('returns both instants of a wall time the clocks pass twice, earlier first', () => {
		expect(resolveWallTime('2027-11-07T01:30', NEW_YORK)).toEqual({
			kind: 'repeated',
			first: Date.parse('2027-11-07T05:30:00Z'),
			second: Date.parse('2027-11-07T06:30:00Z'),
		});
		expect(resolveWallTime('2027-11-07T02:00', NEW_YORK)).toEqual({
			kind: 'exact',
			instant: Date.parse('2027-11-07T07:00:00Z'),
		});
	});

	it('handles a half-hour daylight saving shift', () => {
		// Lord Howe Island moves its clocks back 30 minutes at 2:00 AM on 2027-04-04.
		expect(resolveWallTime('2027-04-04T01:45', 'Australia/Lord_Howe')).toEqual({
			kind: 'repeated',
			first: Date.parse('2027-04-03T14:45:00Z'),
			second: Date.parse('2027-04-03T15:15:00Z'),
		});
	});

	it('resolves in UTC without gaps or repeats', () => {
		expect(resolveWallTime('2027-03-14T02:30', 'UTC')).toEqual({
			kind: 'exact',
			instant: Date.parse('2027-03-14T02:30:00Z'),
		});
	});

	it.each(['', '2027-02-30T09:00', '2027-13-01T09:00', '2027-02-16 09:00', '2027-02-16T24:00', '0099-01-01T00:00'])(
		'refuses %j as no wall time',
		(value) => {
			expect(resolveWallTime(value, NEW_YORK)).toEqual({ kind: 'invalid' });
		},
	);
});

describe('zonedWallTime', () => {
	it('reads an instant as the datetime-local value in the zone', () => {
		expect(zonedWallTime(Date.parse('2027-02-16T14:00:00Z'), NEW_YORK)).toBe('2027-02-16T09:00');
		expect(zonedWallTime(Date.parse('2027-11-07T06:30:00Z'), NEW_YORK)).toBe('2027-11-07T01:30');
		expect(zonedWallTime(Date.parse('2027-02-16T14:00:00Z'), 'UTC')).toBe('2027-02-16T14:00');
	});
});

describe('offsetMinutes and formatOffset', () => {
	it('names the offset in force at an instant', () => {
		expect(offsetMinutes(Date.parse('2027-02-16T14:00:00Z'), NEW_YORK)).toBe(-300);
		expect(offsetMinutes(Date.parse('2027-07-01T13:00:00Z'), NEW_YORK)).toBe(-240);
		expect(offsetMinutes(Date.parse('2027-07-01T13:00:00.250Z'), NEW_YORK)).toBe(-240);
		expect(offsetMinutes(Date.parse('2027-07-01T13:00:00Z'), 'Asia/Kolkata')).toBe(330);
	});

	it('writes an offset with a true minus sign', () => {
		expect(formatOffset(-300)).toBe('UTC−05:00');
		expect(formatOffset(330)).toBe('UTC+05:30');
		expect(formatOffset(0)).toBe('UTC+00:00');
	});
});

describe('formatting', () => {
	it('shows the weekday, date, year, time and offset', () => {
		expect(formatZonedDateTime('2027-02-16T14:00:00Z', NEW_YORK)).toBe('Tue, Feb 16, 2027, 9:00 AM (UTC−05:00)');
		expect(formatZonedDateTime('2027-02-16T14:00:00Z', 'UTC')).toBe('Tue, Feb 16, 2027, 2:00 PM (UTC+00:00)');
	});

	it('splits a time into its date and its time of day, with nothing lost', () => {
		expect(formatZonedDateTimeLines('2027-02-16T14:00:00Z', NEW_YORK)).toEqual([
			'Tue, Feb 16, 2027',
			'9:00 AM (UTC−05:00)',
		]);
		expect(formatZonedDateTimeLines('2027-11-07T06:30:00Z', NEW_YORK)).toEqual([
			'Sun, Nov 7, 2027',
			'1:30 AM (UTC−05:00)',
		]);
		expect(formatZonedDateTimeLines('not a date', NEW_YORK)).toEqual(['—', '']);
	});

	it('keeps the date in a locale that puts the time first', async () => {
		const RealDateTimeFormat = Intl.DateTimeFormat;
		vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(
			function(locale?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
				return new RealDateTimeFormat(locale ?? 'vi-VN', options);
			} as typeof Intl.DateTimeFormat,
		);
		try {
			vi.resetModules();
			const { formatZonedDateTimeLines: lines } = await import('./zonedTime');
			const [date, time] = lines('2027-02-16T14:00:00Z', NEW_YORK);
			expect(date).toMatch(/16.*2027/);
			expect(time).toContain('(UTC−05:00)');
		} finally {
			vi.restoreAllMocks();
		}
	});

	it('tells the two occurrences of a repeated time apart by offset', () => {
		expect(formatZonedTimeOfDay('2027-11-07T05:30:00Z', NEW_YORK)).toBe('1:30 AM (UTC−04:00)');
		expect(formatZonedTimeOfDay('2027-11-07T06:30:00Z', NEW_YORK)).toBe('1:30 AM (UTC−05:00)');
	});

	it('never throws on a time it cannot read', () => {
		expect(formatZonedDateTime('not a date', NEW_YORK)).toBe('—');
		expect(formatZonedTimeOfDay(Number.NaN, NEW_YORK)).toBe('—');
		expect(formatZonedDate('', NEW_YORK)).toBe('—');
	});

	it('shows a date with its year', () => {
		expect(formatZonedDate('2027-02-16T03:00:00Z', NEW_YORK)).toBe('Feb 15, 2027');
	});
});
