import { fakeHarperClient } from '@/test/fakeHarperClient';
import { describe, expect, it } from 'vitest';
import { deleteTableRecords, describeIncompleteDelete } from './deleteTableRecords';

describe('describeIncompleteDelete', () => {
	it('reads a clean delete as complete', () => {
		expect(describeIncompleteDelete({ deleted_hashes: ['a', 'b'], skipped_hashes: [] }, 2)).toBeUndefined();
	});

	// `skipped_hashes` only adds detail; an absent one must not turn a provable delete into an error.
	it('reads an absent skipped list as nothing skipped', () => {
		expect(describeIncompleteDelete({ deleted_hashes: ['a', 'b'] }, 2)).toBeUndefined();
	});

	it('treats an absent deleted list as unproven', () => {
		for (const response of [{ message: 'deleted' }, undefined, { skipped_hashes: [] }]) {
			const incomplete = describeIncompleteDelete(response, 2);
			expect(incomplete?.message).toContain("didn't report which records");
			expect(incomplete?.wroteNothing).toBe(false);
		}
	});

	it('reports the records the server skipped', () => {
		const incomplete = describeIncompleteDelete({ deleted_hashes: ['a'], skipped_hashes: ['b'] }, 2);
		expect(incomplete?.message).toContain('deleted 1 of 2');
		expect(incomplete?.message).toContain('skipped 1');
		expect(incomplete?.wroteNothing).toBe(false);
	});

	it('reports a delete that removed nothing as having written nothing', () => {
		const incomplete = describeIncompleteDelete({ deleted_hashes: [], skipped_hashes: ['a'] }, 1);
		expect(incomplete?.wroteNothing).toBe(true);
	});

	// Present but not an array: that responder does answer `delete`, so its answer is unreadable
	// rather than absent -- and an unreadable answer must not be reported as a success.
	it('treats a present-but-unreadable hash list as unproven, not empty', () => {
		for (const response of [{ skipped_hashes: null }, { deleted_hashes: 'a,b' }, { skipped_hashes: 3 }]) {
			const incomplete = describeIncompleteDelete(response as never, 2);
			expect(incomplete).toBeDefined();
			// Undecidable, so the caller still refreshes: the delete may have landed and replicated.
			expect(incomplete?.wroteNothing).toBe(false);
		}
	});
});

describe('deleteTableRecords', () => {
	const target = { entityId: 'instance-1', databaseName: 'data', tableName: 'pets' };
	const deleted = (request: Record<string, unknown>) => ({
		body: { message: 'deleted', deleted_hashes: request.hash_values, skipped_hashes: [] },
	});

	it('sends BigInt keys, alone or inside a composite key, over CBOR', async () => {
		const keys = [-(2n ** 60n), 2n ** 70n, [2n ** 54n + 1n, 'a']];
		const { client, requests } = fakeHarperClient(deleted);

		const response = await deleteTableRecords({
			...target,
			instanceClient: client,
			hashValues: keys,
			encoding: 'cbor',
		});

		expect(response?.deleted_hashes).toEqual(keys);
		expect(requests).toEqual([{
			cbor: true,
			body: expect.objectContaining({ operation: 'delete', hash_values: keys }),
		}]);
	});

	it('sends JSON by default', async () => {
		const { client, requests } = fakeHarperClient(deleted);

		await deleteTableRecords({ ...target, instanceClient: client, hashValues: ['a'] });

		expect(requests[0]).toEqual({ cbor: false, body: expect.objectContaining({ hash_values: ['a'] }) });
	});

	it.each([[[5n]], [[['a', 5n]]]])('sends nothing when a BigInt key would have to go as JSON: %o', async (keys) => {
		const { client, requests } = fakeHarperClient(deleted);

		await expect(deleteTableRecords({ ...target, instanceClient: client, hashValues: keys })).rejects.toThrow(
			'nothing was deleted',
		);
		expect(requests).toEqual([]);
	});
});
