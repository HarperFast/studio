/** A list key Harper can store and delete by, whose parts survive the grid's JSON read unchanged. */
export function isCompositeKey(value: unknown): value is unknown[] {
	return Array.isArray(value) && value.length > 0
		&& value.every((part) =>
			part === null || typeof part === 'string' || typeof part === 'boolean'
			|| (typeof part === 'number' && Number.isFinite(part))
		);
}
