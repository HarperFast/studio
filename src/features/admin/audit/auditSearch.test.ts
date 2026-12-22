import { isUtcDay, validateAuditSearch } from '@/features/admin/audit/auditSearch';
import { describe, expect, it } from 'vitest';

describe('validateAuditSearch', () => {
	it('keeps each filter it knows, trimmed', () => {
		expect(validateAuditSearch({
			userId: ' usr-1 ',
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

	it('drops what it does not know or cannot read', () => {
		expect(validateAuditSearch({
			userId: '   ',
			action: 'update',
			table: { nested: true },
			from: '2026-10-1',
			to: '2026-02-30',
			sort: 'createdAt',
		})).toEqual({});
	});

	it('reads back an id the router parsed as a number, unless digits were lost', () => {
		expect(validateAuditSearch({ recordId: 42 })).toEqual({ recordId: '42' });
		expect(validateAuditSearch({ recordId: Number('12345678901234567890') })).toEqual({});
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
