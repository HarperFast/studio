import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));

import { AUDIT_PAGE_SIZE, auditQueryString, getAuditPage } from '@/features/admin/audit/auditAdminApi';

const row = (n: number) => ({
	id: `aud-${n}`,
	createdAt: '2026-10-01T00:00:00.000Z',
	userId: 'usr-1',
	endpoint: 'Admin/Plan',
	action: 'UPDATE',
	table: 'Plan',
	recordId: 'pln-1',
	from: { priceUsd: 1 },
	to: { priceUsd: 2 },
});

describe('auditQueryString', () => {
	it('asks for one row past the page, newest first by the server default', () => {
		expect(auditQueryString({}, 0)).toBe('limit(0,101)');
		expect(auditQueryString({}, 200)).toBe('limit(200,301)');
	});

	it('sends each column filter as an equality, values encoded', () => {
		expect(auditQueryString({ userId: 'usr-1', endpoint: 'Admin/Plan', action: 'DELETE', table: 'Plan' }, 0))
			.toBe('userId=usr-1&endpoint=Admin%2FPlan&table=Plan&action=DELETE&limit(0,101)');
		expect(auditQueryString({ recordId: 'a&b=c|d' }, 0)).toBe('recordId=a%26b%3Dc%7Cd&limit(0,101)');
	});

	it('encodes the punctuation encodeURIComponent leaves bare, which could read as query syntax', () => {
		expect(auditQueryString({ recordId: '!abc' }, 0)).toBe('recordId=%21abc&limit(0,101)');
		expect(auditQueryString({ recordId: "(it's)*" }, 0)).toBe('recordId=%28it%27s%29%2A&limit(0,101)');
	});

	it('sends the spaces around an id', () => {
		expect(auditQueryString({ recordId: ' 1e5 ' }, 0)).toBe('recordId=%201e5%20&limit(0,101)');
	});

	it('bounds the day range as whole UTC days, the last one included', () => {
		expect(auditQueryString({ from: '2026-10-01', to: '2026-10-31' }, 0))
			.toBe('createdAt=ge=2026-10-01&createdAt=lt=2026-11-01&limit(0,101)');
		expect(auditQueryString({ to: '2026-12-31' }, 0)).toBe('createdAt=lt=2027-01-01&limit(0,101)');
		expect(auditQueryString({ to: '9999-12-31' }, 0)).toBe('limit(0,101)');
	});

	it('never sends a colon in a comparison value, which Harper would read as a type prefix', () => {
		const query = auditQueryString({ from: '2026-10-01', to: '2026-10-02', recordId: 'a:b' }, 0);
		expect(query.split('&').filter((part) => part.includes('=')).every((part) => !part.includes(':'))).toBe(true);
	});
});

describe('getAuditPage', () => {
	beforeEach(() => get.mockReset());

	it('shows a full page and knows another follows from the extra row', async () => {
		get.mockResolvedValue({ data: Array.from({ length: AUDIT_PAGE_SIZE + 1 }, (_, n) => row(n)) });
		const page = await getAuditPage({ table: 'Plan' }, 100);
		expect(get).toHaveBeenCalledWith('/Admin/Audit/?table=Plan&limit(100,201)');
		expect(page.rows).toHaveLength(AUDIT_PAGE_SIZE);
		expect(page.rows[0].id).toBe('aud-0');
		expect(page.hasNext).toBe(true);
	});

	it('treats a short page as the last', async () => {
		get.mockResolvedValue({ data: [row(1), row(2)] });
		expect(await getAuditPage({}, 0)).toEqual({ rows: [row(1), row(2)], hasNext: false });
	});

	it('drops an unreadable row without moving a later one onto this page', async () => {
		const rows: unknown[] = Array.from({ length: AUDIT_PAGE_SIZE + 1 }, (_, n) => row(n));
		rows[3] = { id: null };
		get.mockResolvedValue({ data: rows });
		const page = await getAuditPage({}, 0);
		expect(page.rows).toHaveLength(AUDIT_PAGE_SIZE - 1);
		expect(page.rows.at(-1)?.id).toBe(`aud-${AUDIT_PAGE_SIZE - 1}`);
		expect(page.hasNext).toBe(true);
	});

	it('refuses an answer that is not a list', async () => {
		get.mockResolvedValue({ data: { id: 'aud-1' } });
		await expect(getAuditPage({}, 0)).rejects.toThrow('did not answer with a list');
	});
});
