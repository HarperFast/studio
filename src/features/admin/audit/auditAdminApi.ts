// Central manager's staff write history, `GET /Admin/Audit/` (central-manager#1023, src/resources/admin/Audit.js),
// hand-typed: the generated SDK does not carry the path, so the URL is cast as elsewhere.
import { apiClient } from '@/config/apiClient';
import { AUDIT_TEXT_FILTERS, AuditAction, AuditSearch } from '@/features/admin/audit/auditSearch';
import { infiniteQueryOptions } from '@tanstack/react-query';

/**
 * One staff write. `from`/`to` hold only the attributes that changed: a CREATE's `from` and a DELETE's `to` are null,
 * a DELETE's `from` describes the deleted record, and an OPERATION's `to` is the request it was started with.
 */
export interface AuditRow {
	id: string;
	createdAt: string;
	userId: string;
	apiTokenId?: string | null;
	endpoint: string;
	action: AuditAction | string;
	table: string | null;
	recordId: string | null;
	from: unknown;
	to: unknown;
}

/** Central manager answers 100 rows when asked for none and at most 500. */
export const AUDIT_PAGE_SIZE = 100;

// Past year 9999 a date needs a six-digit year, and no entry is that new.
function dayAfter(day: string): string | undefined {
	const date = new Date(`${day}T00:00:00.000Z`);
	date.setUTCDate(date.getUTCDate() + 1);
	return date.getUTCFullYear() > 9999 ? undefined : date.toISOString().slice(0, 10);
}

// `encodeURIComponent` leaves these five bare. Harper reads `=!` as an operator; the other four it takes literally today.
const encodeValue = (value: string) =>
	encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The list request's query string: one row past the page, so a next page is known to exist. Days go as bare dates,
 * which Harper reads as UTC midnight; a value holding `:` would be read as a type prefix by its comparison syntax.
 */
export function auditQueryString(filters: AuditSearch, start: number, pageSize = AUDIT_PAGE_SIZE): string {
	const params: string[] = [];
	for (const name of AUDIT_TEXT_FILTERS) {
		const value = filters[name];
		if (value) { params.push(`${name}=${encodeValue(value)}`); }
	}
	if (filters.action) { params.push(`action=${filters.action}`); }
	if (filters.from) { params.push(`createdAt=ge=${filters.from}`); }
	const before = filters.to && dayAfter(filters.to);
	if (before) { params.push(`createdAt=lt=${before}`); }
	params.push(`limit(${start},${start + pageSize + 1})`);
	return params.join('&');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

interface AuditPage {
	rows: AuditRow[];
	hasNext: boolean;
}

export async function getAuditPage(filters: AuditSearch, start: number): Promise<AuditPage> {
	const { data } = await apiClient.get(`/Admin/Audit/?${auditQueryString(filters, start)}` as '/Admin/Region/');
	if (!Array.isArray(data)) { throw new Error('Central manager did not answer with a list of audit entries.'); }
	const rows = (data as unknown[]).slice(0, AUDIT_PAGE_SIZE)
		.filter((row): row is AuditRow => isObject(row) && typeof row.id === 'string');
	return { rows, hasNext: data.length > AUDIT_PAGE_SIZE };
}

/**
 * One reading of the list, all its pages in one query, so they always leave the cache together. Offsets count from the
 * newest entry: a refetch would shift the rows under the reader, and an older page beside a fresher newer one would skip
 * the entries between them. So a page that was read never refetches, and closing the list or changing its filters drops all.
 */
export function auditQueryOptions(filters: AuditSearch) {
	return infiniteQueryOptions({
		queryKey: ['fabric-admin', 'audit', filters],
		queryFn: ({ pageParam }) => getAuditPage(filters, pageParam),
		initialPageParam: 0,
		getNextPageParam: (last: AuditPage, pages) => last.hasNext ? pages.length * AUDIT_PAGE_SIZE : undefined,
		// Not `Infinity` once read: a failed older page marks the whole list stale, and focus would refetch it.
		staleTime: (query) => query.state.data ? 'static' : 0,
		gcTime: 0,
		retry: false,
		meta: { quietErrors: true },
	});
}
