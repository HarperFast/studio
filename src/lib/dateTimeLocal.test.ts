import { describe, expect, it } from 'vitest';
import { toDateTimeLocalValue } from './dateTimeLocal';

describe('toDateTimeLocalValue', () => {
	it('writes the local date and time, padded, in the form the input reads back', () => {
		const date = new Date(2026, 0, 5, 9, 7, 3);
		expect(toDateTimeLocalValue(date)).toBe('2026-01-05T09:07:03');
		expect(Date.parse(toDateTimeLocalValue(date))).toBe(date.getTime());
	});
});
