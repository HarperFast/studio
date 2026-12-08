import { fakeHarperClient } from '@/test/fakeHarperClient';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { getSearchByValue, getSearchByValueOptions } from './getSearchByValue';

const params = {
	entityId: 'instance-1',
	databaseName: 'data',
	tableName: 'pets',
	searchAttribute: 'id',
	sort: { attribute: 'id', descending: false },
	pageIndex: 0,
	pageSize: 20,
	onlyIfCached: false,
};

describe('getSearchByValue', () => {
	it('reads keys and integers past 2^53 exactly over CBOR', async () => {
		const rows = [{ id: 2n ** 53n + 1n, count: -(2n ** 70n), nested: { big: 2n ** 60n }, double: 2 ** 55 }];
		const { client, requests } = fakeHarperClient(() => ({ body: rows }));

		const { data } = await getSearchByValue({ ...params, instanceClient: client, encoding: 'cbor' });

		expect(data).toEqual(rows);
		expect(requests).toEqual([
			{ cbor: true, body: expect.objectContaining({ operation: 'search_by_value', search_value: '*' }) },
		]);
	});

	it('reads JSON by default, as every other caller expects', async () => {
		const { client, requests } = fakeHarperClient(() => ({ body: [{ id: 'a' }] }));

		const { data } = await getSearchByValue({ ...params, instanceClient: client });

		expect(data).toEqual([{ id: 'a' }]);
		expect(requests[0].cbor).toBe(false);
	});

	it.each(['json', 'cbor'] as const)('reads a missing table as an empty page over %s', async (encoding) => {
		const { client } = fakeHarperClient(() => ({
			status: 404,
			json: true,
			body: { error: "Table 'data.pets' does not exist" },
		}));

		await expect(getSearchByValue({ ...params, instanceClient: client, encoding })).resolves.toEqual({ data: [] });
	});

	it('refuses a successful CBOR read answered in JSON, which has already rounded its integers', async () => {
		const { client } = fakeHarperClient(() => ({ json: true, body: [{ id: 1 }] }));

		await expect(getSearchByValue({ ...params, instanceClient: client, encoding: 'cbor' })).rejects.toThrow(
			"Harper didn't answer in CBOR",
		);
	});
});

describe('getSearchByValueOptions', () => {
	it('keys and labels each page by the encoding that read it', async () => {
		const { client } = fakeHarperClient(() => ({ body: [{ id: 5n }] }));
		const options = { ...params, enabled: true, instanceClient: client };
		const cbor = getSearchByValueOptions({ ...options, encoding: 'cbor' });
		const json = getSearchByValueOptions(options);

		expect(cbor.queryKey.at(-1)).toBe('cbor');
		expect(json.queryKey.at(-1)).toBe('json');
		await expect(new QueryClient().fetchQuery(cbor)).resolves.toEqual({ data: [{ id: 5n }], encoding: 'cbor' });
	});
});
