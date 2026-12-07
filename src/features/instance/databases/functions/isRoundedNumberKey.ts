/**
 * A whole number past 2^53, which JSON may have rounded on the way to the grid: a BigInt key stored over
 * CBOR reads back as the nearest double, so it no longer names the record it came from.
 */
export function isRoundedNumberKey(key: unknown): boolean {
	return typeof key === 'number' && Number.isInteger(key) && !Number.isSafeInteger(key);
}
