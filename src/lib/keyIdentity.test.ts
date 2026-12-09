import { describe, expect, it } from 'vitest';
import { containsBigInt, keyIdentity } from './keyIdentity';

describe('keyIdentity', () => {
	it('tells a BigInt from the number and the string with the same digits', () => {
		const identities = [5n, 5, '5', [5n], [5], ['5'], 2n ** 70n, -(2n ** 60n)].map(keyIdentity);

		expect(new Set(identities).size).toBe(identities.length);
	});

	it('gives equal keys the same identity', () => {
		expect(keyIdentity([2n ** 54n + 1n, 'a'])).toBe(keyIdentity([18014398509481985n, 'a']));
		expect(keyIdentity(new Date(5))).toBe(keyIdentity(new Date(5)));
	});

	it('tells apart keys Harper would never hold, rather than throwing or merging them', () => {
		const odd = Object.assign(Object.create(null) as object, { a: 1 });
		const identities = [
			{ a: 1 },
			{ a: 2 },
			odd,
			Uint8Array.from([1]),
			Uint8Array.from([2]),
			new Map([[1, 2]]),
			new Map([[1, 3]]),
			new Set([1]),
			null,
		].map(keyIdentity);

		expect(new Set(identities).size).toBe(identities.length - 1);
		expect(keyIdentity({ a: 1 })).toBe(keyIdentity(odd));
	});

	it('is safe to hash as JSON', () => {
		expect(() => JSON.stringify([keyIdentity(5n)])).not.toThrow();
	});
});

describe('containsBigInt', () => {
	it('finds a BigInt at any depth of a composite key', () => {
		expect(containsBigInt(5n)).toBe(true);
		expect(containsBigInt(['a', [1, 5n]])).toBe(true);
		expect(containsBigInt(['a', 5, null])).toBe(false);
		expect(containsBigInt('5')).toBe(false);
	});
});
