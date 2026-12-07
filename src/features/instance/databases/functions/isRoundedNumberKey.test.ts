import { describe, expect, it } from 'vitest';
import { isRoundedNumberKey } from './isRoundedNumberKey';

describe('isRoundedNumberKey', () => {
	it('flags a whole number JSON can no longer hold exactly', () => {
		expect(isRoundedNumberKey(2 ** 53)).toBe(true);
		expect(isRoundedNumberKey(-(2 ** 53))).toBe(true);
		expect(isRoundedNumberKey(Number(9007199254740993n))).toBe(true);
		expect(isRoundedNumberKey(['a', 2 ** 53])).toBe(true);
		expect(isRoundedNumberKey(Infinity)).toBe(true);
		expect(isRoundedNumberKey(-Infinity)).toBe(true);
	});

	it('passes every key the grid can name exactly', () => {
		for (const key of [Number.MAX_SAFE_INTEGER, 0, -1, 1.5, 'a', 5n, null, undefined, [1], ['a', 2]]) {
			expect(isRoundedNumberKey(key), String(key)).toBe(false);
		}
	});
});
