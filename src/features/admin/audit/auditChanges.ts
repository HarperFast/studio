import type { AuditRow } from '@/features/admin/audit/auditAdminApi';

/** Stands in for a credential's value. A symbol, so no recorded value can collide with it. */
export const HIDDEN = Symbol('hidden');

const CREDENTIAL_NAME = /pass(word|wd|phrase)|secret|token|apikey|privatekey|credential|cookie|authorization/;
// A token's id or expiry, or a count or limit of them, names the credential without holding it. Read by word, so
// `token_pat` and `cookieSid` stay hidden.
const LAST_WORD_ABOUT = new Set(['id', 'ids', 'at']);
const MEASURE_WORD = new Set(['count', 'max', 'min', 'limit', 'length', 'size']);

/** Whether an attribute's name says it holds a credential: `tempPassword`, `cloneToken`, `STRIPE_SECRET_KEY`. */
export function isCredentialName(name: string): boolean {
	const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
	return CREDENTIAL_NAME.test(words.join(''))
		&& !LAST_WORD_ABOUT.has(words.at(-1) ?? '')
		&& !words.some((word) => MEASURE_WORD.has(word));
}

/**
 * The value with every credential-named attribute's value replaced by {@link HIDDEN}, at any depth. Central manager's
 * recorder stores what each endpoint hands it and redacts nothing itself, so this guards the endpoints that might.
 * A flag (`resetPassword: true`) stays readable: one bit holds no secret.
 */
export function hideCredentials(value: unknown, name?: string): unknown {
	if (value === null || value === undefined || typeof value === 'boolean') { return value; }
	if (name !== undefined && isCredentialName(name)) { return HIDDEN; }
	if (Array.isArray(value)) { return value.map((item) => hideCredentials(item)); }
	if (typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hideCredentials(item, key)]));
	}
	return value;
}

export interface ChangeRow {
	attribute: string;
	before?: unknown;
	after?: unknown;
}

export type ChangeColumn = 'before' | 'after';

// An OPERATION shows a before column only when its endpoint recorded one.
export function changeColumns(entry: Pick<AuditRow, 'action' | 'from'>): ChangeColumn[] {
	switch (entry.action) {
		case 'CREATE':
			return ['after'];
		case 'DELETE':
			return ['before'];
		case 'OPERATION':
			return isPlainObject(entry.from) && Object.keys(entry.from).length ? ['before', 'after'] : ['after'];
		default:
			return ['before', 'after'];
	}
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export const WHOLE_VALUE = '(value)';

function sideAttributes(value: unknown, owner: Pick<AuditRow, 'table' | 'recordId'>): Record<string, unknown> {
	if (value === null || value === undefined) { return {}; }
	// A Configuration row's id is its key, so its `value` holds whatever that key names.
	const key = owner.table === 'Configuration' ? owner.recordId ?? undefined : undefined;
	if (!isPlainObject(value)) { return { [WHOLE_VALUE]: hideCredentials(value, key) }; }
	return Object.fromEntries(
		Object.entries(value).map(([name, item]) => [name, hideCredentials(item, name === 'value' ? key ?? name : name)]),
	);
}

export function changeRows(entry: Pick<AuditRow, 'from' | 'to' | 'table' | 'recordId'>): ChangeRow[] {
	const before = sideAttributes(entry.from, entry);
	const after = sideAttributes(entry.to, entry);
	const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
	return names.map((attribute) => ({
		attribute,
		...(Object.hasOwn(before, attribute) && { before: before[attribute] }),
		...(Object.hasOwn(after, attribute) && { after: after[attribute] }),
	}));
}
