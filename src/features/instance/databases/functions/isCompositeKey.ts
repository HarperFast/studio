/** A list key Harper can store and delete by, whose parts survive the grid's JSON read unchanged. */
export function isCompositeKey(value: unknown): value is unknown[] {
	return Array.isArray(value) && value.length > 0 && value.every(isJsonKeyPart);
}

export function isExactCompositeKey(value: unknown): value is unknown[] {
	return Array.isArray(value) && value.length > 0
		&& value.every((part) => typeof part === 'bigint' || isJsonKeyPart(part));
}

function isJsonKeyPart(part: unknown): boolean {
	return part === null || typeof part === 'string' || typeof part === 'boolean'
		|| (typeof part === 'number' && Number.isFinite(part));
}
