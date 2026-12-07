/**
 * A whole number past 2^53, which JSON may have rounded on the way to the grid: a BigInt key stored over
 * CBOR reads back as the nearest double (or as Infinity past the largest double), so it no longer names the
 * record it came from. A composite key holding one is rounded too.
 */
export function isRoundedNumberKey(key: unknown): boolean {
	if (Array.isArray(key)) {
		return key.some((part) => isRoundedNumberKey(part));
	}
	return typeof key === 'number' && (!Number.isFinite(key) || (Number.isInteger(key) && !Number.isSafeInteger(key)));
}
