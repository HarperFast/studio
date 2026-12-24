import { isUtcDay, validateAuditSearch } from '@/features/admin/audit/auditSearch';
import { describe, expect, it } from 'vitest';

describe('validateAuditSearch', () => {
	it('keeps each filter it knows', () => {
		expect(validateAuditSearch({
			userId: 'usr-1',
			endpoint: 'Admin/Plan',
			action: 'UPDATE',
			table: 'Plan',
			recordId: 'pln-1',
			from: '2026-10-01',
			to: '2026-10-07',
		})).toEqual({
			userId: 'usr-1',
			endpoint: 'Admin/Plan',
			action: 'UPDATE',
			table: 'Plan',
			recordId: 'pln-1',
			from: '2026-10-01',
			to: '2026-10-07',
		});
	});

	it('keeps the spaces an id starts or ends with, which make it another id', () => {
		const spaced = { userId: ' usr-1', endpoint: 'Admin/Plan ', table: ' Plan ', recordId: ' 1e5 ' };
		expect(validateAuditSearch(spaced)).toEqual(spaced);
	});

	it('drops what it does not know or cannot read', () => {
		expect(validateAuditSearch({
			userId: '   ',
			action: 'update',
			table: { nested: true },
			recordId: 42,
			from: '2026-10-1',
			to: '2026-02-30',
			sort: 'createdAt',
		})).toEqual({});
	});
});

describe('isUtcDay', () => {
	it.each([
		['2026-12-31', true],
		['2028-02-29', true],
		['2026-02-29', false],
		['2026-13-01', false],
		['2026-10-01T00:00:00Z', false],
		[20261001, false],
	])('%s → %s', (value, expected) => {
		expect(isUtcDay(value)).toBe(expected);
	});
});
