import type { EntityIds } from '@/features/auth/store/authStore';
import { getSearchByIdOptions } from '@/integrations/api/instance/database/getSearchById';
import { fakeHarperClient } from '@/test/fakeHarperClient';
import { QueryClient } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';

// A row whose declared primary key has no value surfaces here as `null`/`undefined`. If it were
// sent, JSON.stringify turns it into `[null]`, which Harper rejects (500 'hash_values' must be
// strings or numbers) -- see #1199. These guard that it is filtered out before any request.
function makeClient(post = vi.fn()) {
	return { post } as unknown as AxiosInstance;
}

const base = {
	entityId: 'e1' as unknown as EntityIds,
	databaseName: 'data',
	tableName: 'Thing',
};

describe('getSearchByIdOptions', () => {
	it('disables the query when the only id is null (broken primary key)', () => {
		const opts = getSearchByIdOptions({ ...base, instanceClient: makeClient(), enabled: true, ids: [null] });
		expect(opts.enabled).toBe(false);
	});

	it('disables the query when ids is null', () => {
		const opts = getSearchByIdOptions({ ...base, instanceClient: makeClient(), enabled: true, ids: null });
		expect(opts.enabled).toBe(false);
	});

	it('sends only the valid ids, never null/undefined', () => {
		const post = vi.fn().mockResolvedValue({ data: [] });
		const opts = getSearchByIdOptions({
			...base,
			instanceClient: makeClient(post),
			enabled: true,
			ids: [null, 'abc', undefined, 5],
		});
		expect(opts.enabled).toBe(true);
		(opts.queryFn as () => unknown)();
		expect(post).toHaveBeenCalledWith(
			'/',
			// onlyIfCached must be false: the edit fetch needs the real record, not a cache-only hit
			// that answers "Entry is not cached" on a miss (#1199).
			expect.objectContaining({ ids: ['abc', 5], operation: 'search_by_id', onlyIfCached: false }),
			expect.anything(),
		);
	});

	it('honors a false enabled flag even with valid ids', () => {
		const opts = getSearchByIdOptions({ ...base, instanceClient: makeClient(), enabled: false, ids: ['abc'] });
		expect(opts.enabled).toBe(false);
	});
});

describe('getSearchByIdOptions with a BigInt key', () => {
	const key = 2n ** 54n + 1n;
	const bigKeyed = (answer: (request: Record<string, unknown>) => unknown) => {
		const { client, requests } = fakeHarperClient((request) => ({ body: answer(request) }));
		const options = getSearchByIdOptions({
			...base,
			instanceClient: client,
			enabled: true,
			ids: [key],
			encoding: 'cbor',
			primaryKey: 'id',
		});
		return { options, requests };
	};

	it('opens it with an exact search_by_conditions, since search_by_id refuses a BigInt', async () => {
		const { options, requests } = bigKeyed(() => [{ id: key, name: 'Rex' }]);

		await expect(new QueryClient().fetchQuery(options)).resolves.toMatchObject({ data: [{ id: key, name: 'Rex' }] });
		expect(requests).toEqual([{
			cbor: true,
			body: expect.objectContaining({
				operation: 'search_by_conditions',
				conditions: [{ search_attribute: 'id', search_type: 'equals', search_value: key }],
				limit: 2,
				onlyIfCached: false,
			}),
		}]);
	});

	it('answers an empty list when nothing is stored under it', async () => {
		const { options } = bigKeyed(() => []);

		await expect(new QueryClient().fetchQuery(options)).resolves.toMatchObject({ data: [] });
	});

	it.each([
		['two records', [{ id: key }, { id: key }]],
		['a record under a different key', [{ id: Number(key) }]],
	])('opens nothing when the search finds %s', async (_label, answer) => {
		const { options } = bigKeyed(() => answer);

		await expect(new QueryClient().fetchQuery(options)).rejects.toThrow(
			"Searching by this id didn't find exactly this one record",
		);
	});

	it('is disabled where it would have to go as JSON, or without the primary key to search', () => {
		const params = { ...base, instanceClient: makeClient(), enabled: true, ids: [key] };
		expect(getSearchByIdOptions({ ...params, encoding: 'json', primaryKey: 'id' }).enabled).toBe(false);
		expect(getSearchByIdOptions({ ...params, encoding: 'cbor' }).enabled).toBe(false);
	});

	it('keys a BigInt apart from the number and the string with the same digits', () => {
		const keyFor = (id: unknown) =>
			getSearchByIdOptions({ ...base, instanceClient: makeClient(), enabled: true, ids: [id], encoding: 'cbor' })
				.queryKey;
		const keys = [keyFor(5n), keyFor(5), keyFor('5')].map((queryKey) => JSON.stringify(queryKey));

		expect(new Set(keys).size).toBe(3);
	});
});
