// The audit page's filters as its URL carries them. Kept apart from the API module so the route can validate its search
// params without loading the page's code.
export const AUDIT_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'OPERATION'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Column filters on `/Admin/Audit/`. `from` and `to` are whole UTC days (`YYYY-MM-DD`), `to` included. */
export interface AuditSearch {
	userId?: string;
	endpoint?: string;
	action?: AuditAction;
	table?: string;
	recordId?: string;
	from?: string;
	to?: string;
}

export const AUDIT_TEXT_FILTERS = ['userId', 'endpoint', 'table', 'recordId'] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isUtcDay(value: unknown): value is string {
	if (typeof value !== 'string' || !DAY.test(value)) { return false; }
	const date = new Date(`${value}T00:00:00.000Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

// The router parses each search value as JSON, so `?recordId=42` arrives as a number.
function filterText(value: unknown): string | undefined {
	const raw = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
	return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export function validateAuditSearch(search: Record<string, unknown>): AuditSearch {
	const result: AuditSearch = {};
	for (const name of AUDIT_TEXT_FILTERS) {
		const value = filterText(search[name]);
		if (value) { result[name] = value; }
	}
	if (AUDIT_ACTIONS.includes(search.action as AuditAction)) { result.action = search.action as AuditAction; }
	if (isUtcDay(search.from)) { result.from = search.from; }
	if (isUtcDay(search.to)) { result.to = search.to; }
	return result;
}
