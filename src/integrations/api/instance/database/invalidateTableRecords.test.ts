import { describe, expect, it, vi } from 'vitest';
import {
	describeInvalidateResult,
	invalidateTableRecords,
	offersInvalidate,
	supportsInvalidate,
} from './invalidateTableRecords';

describe('supportsInvalidate', () => {
	it('starts at the first 5.5 prerelease', () => {
		expect(supportsInvalidate('5.4.2')).toBe(false);
		expect(supportsInvalidate('5.5.0-alpha.1')).toBe(true);
		expect(supportsInvalidate('5.5.0')).toBe(true);
		expect(supportsInvalidate('6.0.0')).toBe(true);
		expect(supportsInvalidate(undefined)).toBe(false);
	});
});

describe('offersInvalidate', () => {
	it('waits for the version, then offers it unless the version predates the operation', () => {
		expect(offersInvalidate(undefined, false)).toBe(false);
		expect(offersInvalidate('5.5.0', false)).toBe(false);
		expect(offersInvalidate('5.5.0', true)).toBe(true);
		expect(offersInvalidate('5.4.2', true)).toBe(false);
	});

	// An allowlisted role is denied `registration_info`, and that role is who an `invalidate` grant is for.
	it('offers it when Harper will not say which version it is', () => {
		expect(offersInvalidate(undefined, true)).toBe(true);
	});
});

describe('invalidateTableRecords', () => {
	it('sends the ids as given, with the refresh flag', async () => {
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: [1, 'a'] } });
		const data = await invalidateTableRecords({
			instanceClient: { post } as never,
			databaseName: 'data',
			tableName: 'dog',
			ids: [1, 'a'],
			refresh: false,
		});
		expect(post).toHaveBeenCalledWith('/', {
			operation: 'invalidate',
			database: 'data',
			table: 'dog',
			ids: [1, 'a'],
			refresh: false,
		});
		expect(data).toEqual({ invalidated_hashes: [1, 'a'] });
	});
});

describe('describeInvalidateResult', () => {
	it('reports a clean invalidation as a success', () => {
		expect(describeInvalidateResult({ invalidated_hashes: ['a', 'b'], skipped_hashes: [] }, 2, false)).toEqual({
			failed: false,
			title: '2 records invalidated',
			description: undefined,
		});
	});

	// Harper skips a record it holds no cached copy of; its next read reaches the source anyway.
	it('names skipped records without calling them a failure', () => {
		const result = describeInvalidateResult({ invalidated_hashes: ['a'], skipped_hashes: ['b'] }, 2, false);
		expect(result.failed).toBe(false);
		expect(result.title).toBe('1 record invalidated');
		expect(result.description).toBe('1 record has no cached copy to invalidate.');
	});

	it('reports a refresh that could not reload some records as a failure', () => {
		const result = describeInvalidateResult(
			{ refreshed_hashes: ['a'], skipped_hashes: ['c', 'd'], failed_hashes: ['b'] },
			4,
			true,
		);
		expect(result.failed).toBe(true);
		expect(result.description).toContain('refreshed 1 of 4');
		expect(result.description).toContain("1 record couldn't be reloaded");
		expect(result.description).toContain('2 records have nothing stored to refresh.');
	});

	it('reads a refresh from its own list, not the invalidation one', () => {
		expect(describeInvalidateResult({ refreshed_hashes: ['a'], failed_hashes: [] }, 1, true)).toEqual({
			failed: false,
			title: '1 record refreshed',
			description: undefined,
		});
		expect(describeInvalidateResult({ invalidated_hashes: ['a'] }, 1, true).failed).toBe(true);
	});

	it('treats a missing or unreadable answer as unproven', () => {
		for (
			const [response, refresh] of [
				[undefined, false],
				[{ message: 'done' }, false],
				[{ invalidated_hashes: ['a'], skipped_hashes: null }, false],
				[{ refreshed_hashes: ['a'], failed_hashes: 'b' }, true],
			] as const
		) {
			const result = describeInvalidateResult(response as never, 1, refresh);
			expect(result.failed).toBe(true);
			expect(result.description).toContain("didn't report which records");
		}
	});
});
