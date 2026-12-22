import type { AuditRow } from '@/features/admin/audit/auditAdminApi';

/** Stands in for a credential's value; never a string a real value could be mistaken for. */
export const HIDDEN = Symbol('hidden');

const CREDENTIAL_NAME = /pass(word|wd|phrase)|secret|token|apikey|privatekey|credential|cookie|authorization/;
// A token's id or expiry names the credential without holding it.
const ABOUT_A_CREDENTIAL = /(id|ids|at|count)$/;

/** Whether an attribute's name says it holds a credential: `tempPassword`, `cloneToken`, `STRIPE_SECRET_KEY`. */
export function isCredentialName(name: string): boolean {
	const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
	return CREDENTIAL_NAME.test(normalized) && !ABOUT_A_CREDENTIAL.test(normalized);
}

/**
 * The value with every credential-named attribute's value replaced by {@link HIDDEN}, at any depth. Central manager's
 * recorder stores what each endpoint hands it and redacts nothing itself, so this guards the endpoints that might.
 * A flag (`resetPassword: true`) or a count stays readable: only text and nested values are hidden.
 */
export function hideCredentials(value: unknown, name?: string): unknown {
	if (value === null || typeof value === 'boolean' || typeof value === 'number') { return value; }
	if (name !== undefined && isCredentialName(name)) { return HIDDEN; }
	if (Array.isArray(value)) { return value.map((item) => hideCredentials(item)); }
	if (typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hideCredentials(item, key)]));
	}
	return value;
}

export interface ChangeRow {
	attribute: string;
	/** Absent when that side does not carry the attribute. */
	before?: unknown;
	after?: unknown;
}

export type ChangeColumn = 'before' | 'after';

/**
 * Which sides an entry's change table shows: a CREATE only what was written, a DELETE only what was removed, an
 * OPERATION the request, beside what it replaced when the endpoint recorded that too.
 */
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

/** The attribute's name, for a value that is not an object of attributes. */
export const WHOLE_VALUE = '(value)';

function sideAttributes(value: unknown, owner: Pick<AuditRow, 'table' | 'recordId'>): Record<string, unknown> {
	if (value === null || value === undefined) { return {}; }
	if (!isPlainObject(value)) { return { [WHOLE_VALUE]: hideCredentials(value) }; }
	const attributes = hideCredentials(value) as Record<string, unknown>;
	// A Configuration row's name is its key, so `value` holds whatever that key names.
	if (owner.table === 'Configuration' && owner.recordId && isCredentialName(owner.recordId) && 'value' in attributes) {
		attributes.value = attributes.value === null ? null : HIDDEN;
	}
	return attributes;
}

/** One row per attribute either side carries, in the order the entry lists them, credentials hidden. */
export function changeRows(entry: Pick<AuditRow, 'from' | 'to' | 'table' | 'recordId'>): ChangeRow[] {
	const before = sideAttributes(entry.from, entry);
	const after = sideAttributes(entry.to, entry);
	const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
	return names.map((attribute) => ({
		attribute,
		...(attribute in before && { before: before[attribute] }),
		...(attribute in after && { after: after[attribute] }),
	}));
}
