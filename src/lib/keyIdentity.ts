/**
 * A primary key's value and type as one JSON-safe string, so `1n`, `1` and `'1'` never compare equal and a
 * BigInt can sit in a query key, which TanStack Query hashes with `JSON.stringify`.
 */
export function keyIdentity(key: unknown): string {
	return JSON.stringify(tagged(key));
}

export function containsBigInt(value: unknown): boolean {
	return typeof value === 'bigint' || (Array.isArray(value) && value.some(containsBigInt));
}

function tagged(value: unknown): unknown {
	switch (typeof value) {
		case 'bigint':
			return ['b', value.toString()];
		case 'number':
			return ['n', String(value)];
		case 'string':
			return ['s', value];
		case 'boolean':
			return ['t', value];
	}
	if (Array.isArray(value)) {
		return ['a', value.map(tagged)];
	}
	if (value instanceof Date) {
		return ['d', value.getTime()];
	}
	return ['x', String(value)];
}
