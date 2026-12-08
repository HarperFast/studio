/**
 * A primary key's value and type as one JSON-safe string, so `1n`, `1` and `'1'` never compare equal and a
 * BigInt can sit in a query key, which TanStack Query hashes with `JSON.stringify`.
 */
export function keyIdentity(key: unknown): string {
	return JSON.stringify(tagged(key, 0));
}

const MAX_DEPTH = 32;

export function containsBigInt(value: unknown): boolean {
	return typeof value === 'bigint' || (Array.isArray(value) && value.some(containsBigInt));
}

function tagged(value: unknown, depth: number): unknown {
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
	if (typeof value !== 'object' || value === null) {
		return ['x', String(value)];
	}
	if (depth >= MAX_DEPTH) {
		return ['x', '…'];
	}
	if (Array.isArray(value)) {
		return ['a', value.map((part) => tagged(part, depth + 1))];
	}
	if (value instanceof Date) {
		return ['d', value.getTime()];
	}
	if (value instanceof Uint8Array) {
		return ['u', Array.from(value)];
	}
	if (value instanceof Map || value instanceof Set) {
		return [value instanceof Map ? 'm' : 'e', [...value].map((entry) => tagged(entry, depth + 1))];
	}
	return ['o', Object.entries(value).map(([name, member]) => [name, tagged(member, depth + 1)])];
}
