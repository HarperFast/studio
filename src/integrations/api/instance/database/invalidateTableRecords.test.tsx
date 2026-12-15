// @vitest-environment jsdom
import { keyIdentity } from '@/lib/keyIdentity';
import { describeError, mutationErrorHandler } from '@/react-query/queryClient';
import { fakeHarperClient } from '@/test/fakeHarperClient';
import { MutationCache, onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { translateColumnFilterToSearchCondition } from './getSearchByConditions';
import { getSearchByIdOptions, searchByIdInvalidationKey } from './getSearchById';
import { getTableRecordCountQueryOptions } from './getTableRecordCount';
import {
	describeInvalidateResult,
	holdUnconfirmedRecords,
	invalidateConditionsFor,
	invalidateTableRecords,
	offersInvalidate,
	releaseUnconfirmedRecord,
	supportsInvalidate,
	useInvalidateTableRecords,
	useInvalidationSettled,
	useRecordsBeingInvalidated,
	useUnconfirmedRecords,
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

const request = { entityId: 'ins-1', databaseName: 'data', tableName: 'dog' } as const;

describe('invalidateTableRecords', () => {
	it('sends the ids as given, with the refresh flag', async () => {
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: [1, 'a'] } });
		const data = await invalidateTableRecords({
			...request,
			instanceClient: { post } as never,
			ids: [1, 'a'],
			refresh: false,
		});
		expect(post).toHaveBeenCalledWith('/', {
			operation: 'invalidate',
			database: 'data',
			table: 'dog',
			ids: [1, 'a'],
			refresh: false,
		}, undefined);
		expect(data).toEqual({ invalidated_hashes: [1, 'a'] });
	});

	it('sends conditions in place of ids, joined the way Browse joins its filters', async () => {
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: [] } });
		const conditions = [{ attribute: 'breed', comparator: 'equals', value: 'Husky' }];
		await invalidateTableRecords({ ...request, instanceClient: { post } as never, conditions, refresh: true });
		expect(post.mock.calls[0][1]).toEqual({
			operation: 'invalidate',
			database: 'data',
			table: 'dog',
			conditions,
			operator: 'and',
			refresh: true,
		});
	});

	it('gives a selection by conditions the longer timeout too, since Harper bounds it by its own', async () => {
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: [] } });
		const conditions = [{ attribute: 'breed', comparator: 'equals', value: 'Husky' }];
		await invalidateTableRecords({ ...request, instanceClient: { post } as never, conditions, refresh: false });
		expect(post.mock.calls[0][2]).toEqual({ timeout: 300_000 });
	});

	it("gives a refresh longer than Studio's default timeout, since Harper bounds it by its own", async () => {
		const post = vi.fn().mockResolvedValue({ data: { refreshed_hashes: ['a'] } });
		await invalidateTableRecords({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true });
		expect(post.mock.calls[0][2]).toEqual({ timeout: 300_000 });
	});

	it('sends BigInt keys, alone or inside a composite key, over CBOR', async () => {
		const ids = [2n ** 70n, [2n ** 54n + 1n, 'a']];
		const { client, requests } = fakeHarperClient((body) => ({ body: { invalidated_hashes: body.ids } }));
		const data = await invalidateTableRecords({
			...request,
			instanceClient: client,
			ids,
			refresh: false,
			encoding: 'cbor',
		});
		expect(data?.invalidated_hashes).toEqual(ids);
		expect(requests).toEqual([{ cbor: true, body: expect.objectContaining({ operation: 'invalidate', ids }) }]);
	});

	it('sends nothing when a BigInt condition would have to go as JSON', async () => {
		const post = vi.fn();
		const conditions = [{
			operator: 'or' as const,
			conditions: [
				{ attribute: 'age', comparator: 'equals', value: 1 },
				{ attribute: 'age', comparator: 'equals', value: 2n ** 60n },
			],
		}];
		await expect(invalidateTableRecords({ ...request, instanceClient: { post } as never, conditions, refresh: false }))
			.rejects.toThrow('no record was invalidated');
		expect(post).not.toHaveBeenCalled();
	});

	it.each([[[5n]], [[['a', 5n]]]])('sends nothing when a BigInt key would have to go as JSON: %o', async (ids) => {
		const post = vi.fn();
		await expect(invalidateTableRecords({ ...request, instanceClient: { post } as never, ids, refresh: false }))
			.rejects.toThrow('no record was invalidated');
		expect(post).not.toHaveBeenCalled();
	});
});

describe('useInvalidateTableRecords', () => {
	afterEach(() => vi.restoreAllMocks());

	function renderMutation() {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		client.setQueryData(['ins-1', 'data', 'dog', 'search_by_conditions'], 'page');
		const invalidated = vi.spyOn(client, 'invalidateQueries');
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		return { invalidated, ...renderHook(() => useInvalidateTableRecords(), { wrapper }) };
	}
	const invalidatedKeys = (invalidated: ReturnType<typeof renderMutation>['invalidated']) =>
		invalidated.mock.calls.map(([filters]) => filters?.queryKey);

	it('reports the answer and refetches the grid and the open record even after the view that asked has gone', async () => {
		let answer!: (value: unknown) => void;
		const post = vi.fn(() => new Promise((resolve) => (answer = resolve)));
		const { result, unmount, invalidated } = renderMutation();
		let settled!: Promise<unknown>;
		act(() => {
			settled = result.current.mutateAsync({
				...request,
				instanceClient: { post } as never,
				ids: ['a'],
				refresh: true,
			});
		});
		await vi.waitFor(() => expect(post).toHaveBeenCalled());
		unmount();
		const warned = vi.spyOn(toast, 'error').mockImplementation(() => '');
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		answer({ data: { refreshed_hashes: [], skipped_hashes: [], failed_hashes: ['a'] } });
		await settled;

		expect(warned).toHaveBeenCalledWith('Not every record in "data"."dog" was refreshed', {
			description:
				"Harper refreshed 0 of 1. 1 record didn't finish reloading from the source; Harper's log has the reason.",
		});
		expect(succeeded).not.toHaveBeenCalled();

		await vi.waitFor(() =>
			expect(invalidatedKeys(invalidated)).toEqual([
				searchByIdInvalidationKey('ins-1', 'data', 'dog'),
				['ins-1', 'data', 'dog', 'search_by_conditions'],
			])
		);
	});

	it('reports a clean answer as a success', async () => {
		const succeeded = vi.spyOn(toast, 'success').mockImplementation(() => '');
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: ['b'] } });
		const { result } = renderMutation();
		await act(() =>
			result.current.mutateAsync({ ...request, instanceClient: { post } as never, ids: ['a', 'b'], refresh: false })
		);

		expect(succeeded).toHaveBeenCalledWith('1 record invalidated in "data"."dog"', {
			description: '1 record has no cached copy to invalidate.',
		});
	});

	it('refetches them after a failure too, since a refresh that timed out may have stored some reloads', async () => {
		const post = vi.fn().mockRejectedValue(new Error('timeout'));
		const { result, invalidated } = renderMutation();
		await act(() =>
			result.current.mutateAsync({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true })
				.catch(() => undefined)
		);

		await vi.waitFor(() =>
			expect(invalidatedKeys(invalidated)).toEqual([
				searchByIdInvalidationKey('ins-1', 'data', 'dog'),
				['ins-1', 'data', 'dog', 'search_by_conditions'],
			])
		);
	});

	it('names the table in the one toast a rejected request gets', async () => {
		const warned = vi.spyOn(toast, 'error').mockImplementation(() => '');
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const client = new QueryClient({
			defaultOptions: { mutations: { retry: false } },
			mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		});
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const { result } = renderHook(() => useInvalidateTableRecords(), { wrapper });
		const rejection = new Error('Gateway Timeout');
		const post = vi.fn().mockRejectedValue(rejection);

		await act(() =>
			result.current.mutateAsync({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true })
				.catch(() => undefined)
		);

		expect(warned).toHaveBeenCalledTimes(1);
		expect(warned.mock.calls[0][1]?.description).toBe(
			`Refresh from Source on "data"."dog": ${describeError(rejection).description}`,
		);
	});
});

describe('the records a request Harper did not answer may have reached', () => {
	afterEach(() => vi.restoreAllMocks());

	const unanswered = () => {
		const config = { method: 'post', data: '{"operation":"invalidate"}' } as InternalAxiosRequestConfig;
		return new AxiosError('Request failed with status code 504', AxiosError.ERR_BAD_RESPONSE, config, undefined, {
			status: 504,
			statusText: '',
			data: {},
			headers: {},
			config,
		});
	};

	function renderClient() {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		return { client, wrapper };
	}

	async function settleRequest(wrapper: ReturnType<typeof renderClient>['wrapper'], post: ReturnType<typeof vi.fn>) {
		const { result, unmount } = renderHook(() => useInvalidateTableRecords(), { wrapper });
		await act(() =>
			result.current.mutateAsync({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true })
				.catch(() => undefined)
		);
		unmount();
	}

	it('are held after the view that sent the request has gone, and held for a view opened later', async () => {
		vi.spyOn(toast, 'error').mockImplementation(() => '');
		const { client, wrapper } = renderClient();
		await settleRequest(wrapper, vi.fn().mockRejectedValue(unanswered()));
		const holdKey = [request.entityId, { hold: 'unconfirmed_records' }, 'data', 'dog'];
		expect(client.getQueryCache().find({ queryKey: holdKey })?.gcTime).toBe(Infinity);
		expect(client.getQueryDefaults(holdKey)).toEqual({});

		const { result } = renderHook(() => useUnconfirmedRecords(request.entityId, 'data', 'dog'), { wrapper });

		expect([...result.current.keys]).toEqual([keyIdentity('a')]);
		expect(result.current.everyRecord).toBe(false);
	});

	it.each([
		['an answered refusal', () => vi.fn().mockRejectedValue(new Error('refused'))],
		['a success', () => vi.fn().mockResolvedValue({ data: { refreshed_hashes: ['a'], skipped_hashes: [] } })],
	])('are not held after %s', async (_case, post) => {
		vi.spyOn(toast, 'error').mockImplementation(() => '');
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { wrapper } = renderClient();
		await settleRequest(wrapper, post());

		const { result } = renderHook(() => useUnconfirmedRecords(request.entityId, 'data', 'dog'), { wrapper });

		expect(result.current.keys.size).toBe(0);
	});

	it('are released on their own table only, and not by a reread from before a later request', () => {
		const { client, wrapper } = renderClient();
		const { result } = renderHook(() => ({
			dog: useUnconfirmedRecords(request.entityId, 'data', 'dog'),
			cat: useUnconfirmedRecords(request.entityId, 'data', 'cat'),
		}), { wrapper });
		act(() => {
			holdUnconfirmedRecords(client, request.entityId, 'data', 'dog', ['a', 'b']);
			holdUnconfirmedRecords(client, request.entityId, 'data', 'cat', ['a', 'b']);
		});
		const before = result.current.dog.generation;

		act(() => releaseUnconfirmedRecord(client, request.entityId, 'data', 'cat', keyIdentity('a'), before));
		act(() =>
			releaseUnconfirmedRecord(client, request.entityId, 'data', 'cat', keyIdentity('a'), result.current.cat.generation)
		);
		expect(result.current.dog.readAgain.size).toBe(0);
		expect([...result.current.cat.readAgain]).toEqual([keyIdentity('a')]);

		act(() => holdUnconfirmedRecords(client, request.entityId, 'data', 'dog', undefined));
		act(() => releaseUnconfirmedRecord(client, request.entityId, 'data', 'dog', keyIdentity('a'), before));
		expect(result.current.dog.readAgain.size).toBe(0);
		expect(result.current.dog.everyRecord).toBe(true);
	});

	it('are retired once every record held is read again, and a reread from before stays out of the next hold', () => {
		const { client, wrapper } = renderClient();
		const holdKey = [request.entityId, { hold: 'unconfirmed_records' }, 'data', 'dog'];
		const { result } = renderHook(() => useUnconfirmedRecords(request.entityId, 'data', 'dog'), { wrapper });
		act(() => holdUnconfirmedRecords(client, request.entityId, 'data', 'dog', ['a']));
		const retired = result.current.generation;

		act(() => releaseUnconfirmedRecord(client, request.entityId, 'data', 'dog', keyIdentity('a'), retired));
		expect(client.getQueryCache().find({ queryKey: holdKey })).toBeUndefined();
		expect(result.current.keys.size).toBe(0);

		act(() => holdUnconfirmedRecords(client, request.entityId, 'data', 'dog', ['a']));
		act(() => releaseUnconfirmedRecord(client, request.entityId, 'data', 'dog', keyIdentity('a'), retired));
		expect([...result.current.keys]).toEqual([keyIdentity('a')]);
		expect(result.current.readAgain.size).toBe(0);
	});
});

describe('useRecordsBeingInvalidated', () => {
	afterEach(() => vi.restoreAllMocks());

	it("names a request's records, for its own table only, until its refetch has landed", async () => {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		let landRefetch!: () => void;
		const refetch = new Promise<void>((resolve) => (landRefetch = resolve));
		vi.spyOn(client, 'invalidateQueries').mockReturnValue(refetch);
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const { result } = renderHook(() => ({
			record: useQuery({
				queryKey: [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]],
				queryFn: async () => 'record',
			}),
			mutation: useInvalidateTableRecords(),
			dog: useRecordsBeingInvalidated('ins-1', 'data', 'dog'),
			cat: useRecordsBeingInvalidated('ins-1', 'data', 'cat'),
		}), { wrapper });
		await vi.waitFor(() => expect(result.current.record.data).toBe('record'));
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

		let settled!: Promise<unknown>;
		act(() => {
			settled = result.current.mutation.mutateAsync({
				...request,
				instanceClient: { post } as never,
				ids: ['a'],
				refresh: false,
			});
		});
		await vi.waitFor(() => expect(client.invalidateQueries).toHaveBeenCalledTimes(1));

		expect(result.current.dog).toEqual([['a']]);
		expect(result.current.cat).toEqual([]);

		await act(async () => {
			landRefetch();
			await settled;
		});
		await vi.waitFor(() => expect(result.current.dog).toEqual([]));
	});

	it('names no records for a request by conditions, which can reach any of them', async () => {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		let answer!: (value: unknown) => void;
		const post = vi.fn().mockReturnValue(new Promise((resolve) => (answer = resolve)));
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const { result } = renderHook(() => ({
			mutation: useInvalidateTableRecords(),
			dog: useRecordsBeingInvalidated('ins-1', 'data', 'dog'),
		}), { wrapper });

		act(() => {
			result.current.mutation.mutate({
				...request,
				instanceClient: { post } as never,
				conditions: [{ attribute: 'breed', comparator: 'equals', value: 'Husky' }],
				refresh: false,
			});
		});

		await vi.waitFor(() => expect(result.current.dog).toEqual([undefined]));
		await act(async () => answer({ data: { invalidated_hashes: [], skipped_hashes: [], failed_hashes: [] } }));
		await vi.waitFor(() => expect(result.current.dog).toEqual([]));
	});
});

describe('invalidateConditionsFor', () => {
	const stored = (attribute: string) => ['breed', 'age', 'ownerId'].includes(attribute);

	it("translates Browse's filter into Harper's condition shape, aliases included", () => {
		expect(invalidateConditionsFor([
			{ search_attribute: 'breed', search_type: 'eq', search_value: 'Husky' },
			{ search_attribute: 'age', search_type: 'ne', search_value: 3 },
			{ search_attribute: 'age', search_type: 'between', search_value: [1, 5] },
			{ search_attribute: 'ownerId', search_type: 'starts_with', search_value: 'o' },
		], stored)).toEqual([
			{ attribute: 'breed', comparator: 'equals', value: 'Husky' },
			{ attribute: 'age', comparator: 'not_equal', value: 3 },
			{ attribute: 'age', comparator: 'between', value: [1, 5] },
			{ attribute: 'ownerId', comparator: 'starts_with', value: 'o' },
		]);
	});

	it('offers nothing for a filter Harper would refuse: a relationship path, or an attribute the table does not store', () => {
		const breed = { search_attribute: 'breed', search_type: 'equals', search_value: 'Husky' } as const;
		expect(invalidateConditionsFor([breed, { ...breed, search_attribute: ['owner', 'name'] }], stored))
			.toBeUndefined();
		expect(invalidateConditionsFor([breed, { ...breed, search_attribute: 'ageInMonths' }], stored)).toBeUndefined();
		expect(invalidateConditionsFor([{ ...breed, search_type: 'toString' as never }], stored)).toBeUndefined();
		expect(invalidateConditionsFor([], stored)).toBeUndefined();
	});

	it("keeps an advanced filter's groups, and offers nothing when Harper would refuse any part of one", () => {
		const breed = { search_attribute: 'breed', search_type: 'equals', search_value: 'Husky' } as const;
		const age = { search_attribute: 'age', search_type: 'greater_than', search_value: 3 } as const;
		expect(
			invalidateConditionsFor([breed, {
				operator: 'or',
				conditions: [age, { operator: 'and', conditions: [breed, age] }],
			}], stored),
		)
			.toEqual([
				{ attribute: 'breed', comparator: 'equals', value: 'Husky' },
				{
					operator: 'or',
					conditions: [
						{ attribute: 'age', comparator: 'greater_than', value: 3 },
						{
							operator: 'and',
							conditions: [
								{ attribute: 'breed', comparator: 'equals', value: 'Husky' },
								{ attribute: 'age', comparator: 'greater_than', value: 3 },
							],
						},
					],
				},
			]);
		expect(
			invalidateConditionsFor([{
				operator: 'or',
				conditions: [age, { ...breed, search_attribute: ['owner', 'name'] }],
			}], stored),
		)
			.toBeUndefined();
		expect(invalidateConditionsFor([breed, { operator: 'or', conditions: [age] }], stored)).toBeUndefined();
		expect(invalidateConditionsFor([breed, { operator: 'and', conditions: [age] }], stored)).toHaveLength(2);
		expect(invalidateConditionsFor([breed, { operator: 'and', conditions: [] }], stored)).toBeUndefined();
	});

	it("offers nothing for a number that can't be sent as typed: one rounded past the safe range, -0, or one not finite", () => {
		const age = (search_value: unknown) => [{ search_attribute: 'age', search_type: 'equals' as const, search_value }];
		expect(invalidateConditionsFor(age(Number.MAX_SAFE_INTEGER + 2), stored)).toBeUndefined();
		expect(invalidateConditionsFor(age([1, 2 ** 60]), stored)).toBeUndefined();
		expect(invalidateConditionsFor(age(NaN), stored)).toBeUndefined();
		expect(invalidateConditionsFor(age(-Infinity), stored)).toBeUndefined();
		expect(invalidateConditionsFor(age(-0), stored)).toBeUndefined();
		expect(invalidateConditionsFor(age(0), stored)).toHaveLength(1);
		expect(invalidateConditionsFor(age(Number.MAX_SAFE_INTEGER), stored)).toHaveLength(1);
	});

	it('offers an integer past 2^53 read exactly as a BigInt', () => {
		const condition = translateColumnFilterToSearchCondition(
			'age',
			'9007199254740993',
			{ type: 'BigInt' } as never,
			undefined,
			'cbor',
		);
		expect(invalidateConditionsFor([condition], stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: 9007199254740993n },
		]);
	});

	it('offers nothing for a value the filter parsed into another, though the grid filters on it', () => {
		const typed = (value: string, type: string) => [
			translateColumnFilterToSearchCondition('age', value, { type } as never),
		];
		expect(invalidateConditionsFor(typed('0x10', 'BigInt'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('12abc', 'Int'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('1.5', 'Int'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('1.5', 'Long'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('42.000000000000001', 'BigInt'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('1e-400', 'Float'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('0x10', 'Float'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('0.0', 'Float'), stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: 0 },
		]);
		expect(invalidateConditionsFor(typed('age42', 'Int'), stored)).toBeUndefined();
		// The grid reads a spelling it doesn't know as false.
		expect(invalidateConditionsFor(typed('truue', 'Boolean'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('No', 'Boolean'), stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: false },
		]);
		expect(invalidateConditionsFor(typed('yes', 'Boolean'), stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: true },
		]);
		expect(invalidateConditionsFor(typed('16', 'BigInt'), stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: 16 },
		]);
		// An exponent that writes an integer exactly is read as that integer.
		expect(invalidateConditionsFor(typed('1e3', 'Int'), stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: 1000 },
		]);
		expect(invalidateConditionsFor(typed('2.5e3', 'Long'), stored)).toEqual([
			{ attribute: 'age', comparator: 'equals', value: 2500 },
		]);
		expect(invalidateConditionsFor(typed('1.5e0', 'Int'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(typed('>=2.50', 'Float'), stored)).toEqual([
			{ attribute: 'age', comparator: 'greater_than_equal', value: 2.5 },
		]);
	});

	it("keeps that mark when a filter on a relationship's key moves to the stored foreign key", () => {
		const owner = {
			relatedTableName: 'owner',
			relatedPrimaryKey: 'id',
			relatedAttributes: [{ attribute: 'id', type: 'BigInt' }],
			isToMany: false,
			resolvable: true,
			foreignKeyAttribute: 'ownerId',
		} as never;
		const byOwner = (value: string) => [translateColumnFilterToSearchCondition('owner', value, undefined, owner)];
		expect(invalidateConditionsFor(byOwner('.id 0x10'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(byOwner('.id 42.000000000000001'), stored)).toBeUndefined();
		expect(invalidateConditionsFor(byOwner('.id 16'), stored)).toEqual([
			{ attribute: 'ownerId', comparator: 'equals', value: 16 },
		]);
	});
});

describe('the refetch after a request', () => {
	afterEach(() => vi.restoreAllMocks());

	function clientWrapper() {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		return { client, wrapper };
	}

	it('reads the open record again instead of joining a lookup that began before the request', async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { wrapper } = clientWrapper();
		const answers: ((record: string) => void)[] = [];
		const lookup = vi.fn(() => new Promise<string>((resolve) => answers.push(resolve)));
		const { result } = renderHook(() => ({
			record: useQuery({
				queryKey: [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]],
				queryFn: lookup,
			}),
			mutation: useInvalidateTableRecords(),
			pending: useRecordsBeingInvalidated('ins-1', 'data', 'dog'),
		}), { wrapper });
		await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
		const post = vi.fn().mockResolvedValue({
			data: { refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] },
		});

		act(() =>
			result.current.mutation.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true })
		);
		await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
		await act(async () => answers[0]('before'));
		expect(result.current.pending).toEqual([['a']]);

		await act(async () => answers[1]('after'));
		await vi.waitFor(() => expect(result.current.pending).toEqual([]));
		expect(result.current.record.data).toBe('after');
	});

	it('stays pending while the open record is read again offline, until that read lands', async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const recordKey = [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]];
		let reads = 0;
		const lookup = vi.fn(async () => (++reads === 1 ? 'before' : 'after'));
		const { result } = renderHook(() => ({
			record: useQuery({ queryKey: recordKey, queryFn: lookup }),
			mutation: useInvalidateTableRecords(),
			pending: useRecordsBeingInvalidated('ins-1', 'data', 'dog'),
		}), { wrapper });
		await vi.waitFor(() => expect(result.current.record.data).toBe('before'));
		let answer!: (value: unknown) => void;
		const post = vi.fn(() => new Promise((resolve) => (answer = resolve)));
		act(() =>
			result.current.mutation.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true })
		);
		await vi.waitFor(() => expect(post).toHaveBeenCalled());

		try {
			onlineManager.setOnline(false);
			await act(async () => answer({ data: { refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] } }));
			await vi.waitFor(() => expect(client.getQueryState(recordKey)?.fetchStatus).toBe('paused'));
			expect(client.isMutating()).toBe(1);
		} finally {
			act(() => onlineManager.setOnline(true));
		}

		await vi.waitFor(() => expect(result.current.pending).toEqual([]));
		expect(result.current.record.data).toBe('after');
	});

	it.each([['offline', true], ['online', false]])(
		'stops waiting for a lookup read again %s once its editor closes, and drops it',
		async (_mode, offline) => {
			vi.spyOn(toast, 'success').mockImplementation(() => '');
			const { client, wrapper } = clientWrapper();
			const recordKey = [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]];
			let reads = 0;
			const lookup = () => ++reads === 1 ? Promise.resolve('before') : new Promise<string>(() => {});
			const { result, rerender } = renderHook(({ open }) => {
				useQuery({ queryKey: recordKey, queryFn: lookup, enabled: open });
				return useInvalidateTableRecords();
			}, { wrapper, initialProps: { open: true } });
			await vi.waitFor(() => expect(client.getQueryData(recordKey)).toBe('before'));
			let answer!: (value: unknown) => void;
			const post = vi.fn(() => new Promise((resolve) => (answer = resolve)));
			act(() => result.current.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true }));
			await vi.waitFor(() => expect(post).toHaveBeenCalled());

			try {
				onlineManager.setOnline(!offline);
				await act(async () => answer({ data: { refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] } }));
				await vi.waitFor(() =>
					expect(client.getQueryState(recordKey)?.fetchStatus).toBe(offline ? 'paused' : 'fetching')
				);
				expect(client.isMutating()).toBe(1);
				rerender({ open: false });
				await vi.waitFor(() => expect(client.isMutating()).toBe(0));
				expect(client.getQueryData(recordKey)).toBeUndefined();
			} finally {
				act(() => onlineManager.setOnline(true));
			}
		},
	);

	describe("the table's reads", () => {
		const countKey = ['ins-1', 'data', 'dog', 'record_count', 'exact'];
		const rowsKey = ['ins-1', 'data', 'dog', 'search_by_conditions'];
		const noFetchWithin = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

		function renderTable() {
			vi.spyOn(toast, 'success').mockImplementation(() => '');
			const { client, wrapper } = clientWrapper();
			const countAnswers: ((count: number) => void)[] = [];
			const count = vi.fn(() => new Promise<number>((resolve) => countAnswers.push(resolve)));
			const rowAnswers: ((rows: string) => void)[] = [];
			const rows = vi.fn(() => new Promise<string>((resolve) => rowAnswers.push(resolve)));
			const { result } = renderHook(() => {
				useQuery({ queryKey: countKey, queryFn: count });
				useQuery({ queryKey: rowsKey, queryFn: rows });
				return { mutation: useInvalidateTableRecords(), pending: useRecordsBeingInvalidated('ins-1', 'data', 'dog') };
			}, { wrapper });
			const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });
			const invalidate = () =>
				act(() =>
					result.current.mutation.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: false })
				);
			return { client, result, count, countAnswers, rows, rowAnswers, invalidate };
		}

		it('reads them again once those already running have finished, without holding the request', async () => {
			const { client, result, count, rows, rowAnswers, invalidate } = renderTable();
			await vi.waitFor(() => expect([count.mock.calls.length, rows.mock.calls.length]).toEqual([1, 1]));

			invalidate();
			await vi.waitFor(() => expect(result.current.pending).toEqual([]));
			await noFetchWithin();
			expect(rows).toHaveBeenCalledTimes(1);
			await act(async () => rowAnswers[0]('before'));
			await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(2));
			await act(async () => rowAnswers[1]('after'));
			expect(client.getQueryData(rowsKey)).toBe('after');
		});

		it('reads cached ones again after their running refetch too', async () => {
			const { client, count, countAnswers, rows, rowAnswers, invalidate } = renderTable();
			await vi.waitFor(() => expect([count.mock.calls.length, rows.mock.calls.length]).toEqual([1, 1]));
			await act(async () => {
				countAnswers[0](21);
				rowAnswers[0]('before');
			});
			await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('before'));
			act(() => void client.refetchQueries({ queryKey: rowsKey }));
			await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(2));

			invalidate();
			await noFetchWithin();
			expect(rows).toHaveBeenCalledTimes(2);
			await act(async () => rowAnswers[1]('during'));
			await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(3));
			await act(async () => rowAnswers[2]('after'));
			expect(client.getQueryData(rowsKey)).toBe('after');
		});

		// A full scan the user asked for once: the footer goes back to the estimate until they ask again.
		it('puts an exact count back to nothing, its running scan cancelled, without scanning again', async () => {
			const { client, count, countAnswers, invalidate } = renderTable();
			await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1));
			await act(async () => countAnswers[0](21));
			await vi.waitFor(() => expect(client.getQueryData(countKey)).toBe(21));
			act(() => void client.refetchQueries({ queryKey: countKey }));
			await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(2));

			invalidate();
			await vi.waitFor(() => expect(client.getQueryData(countKey)).toBeUndefined());
			await act(async () => countAnswers[1](22));
			await noFetchWithin();
			expect(client.getQueryData(countKey)).toBeUndefined();
			expect(count).toHaveBeenCalledTimes(2);
		});

		it("does not scan the cache again as other tables' reads change", async () => {
			const { client, count, countAnswers, rows, rowAnswers, invalidate } = renderTable();
			await vi.waitFor(() => expect([count.mock.calls.length, rows.mock.calls.length]).toEqual([1, 1]));
			invalidate();
			await act(async () => rowAnswers[0]('before'));
			await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(2));
			await act(async () => rowAnswers[1]('after'));
			const scans = vi.spyOn(client.getQueryCache(), 'findAll');

			act(() => {
				for (let i = 0; i < 50; i++) { client.setQueryData(['ins-1', 'data', 'cat', i], i); }
			});

			expect(scans.mock.calls.length).toBeLessThan(10);
			await act(async () => countAnswers[0](21));
		});

		it("reads the grid on screen again without waiting for an abandoned filter's read", async () => {
			const { client, count, countAnswers, rows, rowAnswers, invalidate } = renderTable();
			await vi.waitFor(() => expect([count.mock.calls.length, rows.mock.calls.length]).toEqual([1, 1]));
			await act(async () => {
				countAnswers[0](21);
				rowAnswers[0]('before');
			});
			await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('before'));
			const filterKey = ['ins-1', 'data', 'dog', 'search_by_conditions', 'name = "rex"'];
			let answerFilter!: (rows: string) => void;
			void client.prefetchQuery({
				queryKey: filterKey,
				queryFn: () => new Promise<string>((resolve) => (answerFilter = resolve)),
			});
			await vi.waitFor(() => expect(client.getQueryState(filterKey)?.fetchStatus).toBe('fetching'));

			invalidate();
			await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(2));
			await act(async () => rowAnswers[1]('after'));
			await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('after'));
			expect(client.getQueryState(filterKey)?.fetchStatus).toBe('fetching');

			await act(async () => answerFilter('rex'));
			await vi.waitFor(() => expect(client.getQueryState(filterKey)?.isInvalidated).toBe(true));
		});

		it.each([['its running read', 1], ['its reread', 2]])(
			'reads a filter cleared during %s again once that read lands',
			async (_phase, clearedDuringCall) => {
				vi.spyOn(toast, 'success').mockImplementation(() => '');
				const { client, wrapper } = clientWrapper();
				const filterKey = ['ins-1', 'data', 'dog', 'search_by_conditions', 'name = "rex"'];
				const answers: ((rows: string) => void)[] = [];
				const read = vi.fn(() => new Promise<string>((resolve) => answers.push(resolve)));
				const { result, rerender } = renderHook(({ filtered }) => {
					useQuery({ queryKey: filtered ? filterKey : rowsKey, queryFn: read });
					return { mutation: useInvalidateTableRecords(), pending: useRecordsBeingInvalidated('ins-1', 'data', 'dog') };
				}, { wrapper, initialProps: { filtered: true } });
				const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });
				await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));

				act(() =>
					result.current.mutation.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: false })
				);
				await vi.waitFor(() => expect(post).toHaveBeenCalled());
				if (clearedDuringCall === 2) {
					await act(async () => answers[0]('before'));
					await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
				}
				rerender({ filtered: false });
				await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(clearedDuringCall + 1));
				await act(async () => answers[clearedDuringCall]('unfiltered'));

				await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('unfiltered'));
				expect(client.getQueryState(filterKey)?.fetchStatus).toBe('fetching');
				await act(async () => answers[clearedDuringCall - 1]('rex'));
				await vi.waitFor(() =>
					expect(client.getQueryState(filterKey)).toMatchObject({ data: 'rex', isInvalidated: clearedDuringCall === 1 })
				);
			},
		);

		it('settles while a grid on screen waits offline to be read again, and reads it once back online', async () => {
			vi.spyOn(toast, 'success').mockImplementation(() => '');
			const { client, wrapper } = clientWrapper();
			let reads = 0;
			const { result } = renderHook(() => {
				useQuery({ queryKey: rowsKey, queryFn: async () => (++reads === 1 ? 'before' : 'after') });
				return useInvalidateTableRecords();
			}, { wrapper });
			await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('before'));
			let answer!: (value: unknown) => void;
			const post = vi.fn(() => new Promise((resolve) => (answer = resolve)));
			act(() => result.current.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: false }));
			await vi.waitFor(() => expect(post).toHaveBeenCalled());

			try {
				onlineManager.setOnline(false);
				await act(async () => answer({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } }));
				await vi.waitFor(() => expect(client.getQueryState(rowsKey)?.fetchStatus).toBe('paused'));
				await vi.waitFor(() => expect(client.isMutating()).toBe(0));
			} finally {
				act(() => onlineManager.setOnline(true));
			}

			await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('after'));
		});

		it('settles once the open record is read again, while a grid on screen is still being read', async () => {
			vi.spyOn(toast, 'success').mockImplementation(() => '');
			const { client, wrapper } = clientWrapper();
			const recordKey = [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]];
			const lookupAnswers: ((record: string) => void)[] = [];
			const lookup = vi.fn(() => new Promise<string>((resolve) => lookupAnswers.push(resolve)));
			const { result } = renderHook(() => {
				useQuery({ queryKey: rowsKey, queryFn: () => new Promise<string>(() => {}) });
				useQuery({ queryKey: recordKey, queryFn: lookup });
				return useInvalidateTableRecords();
			}, { wrapper });
			await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
			await act(async () => lookupAnswers[0]('before'));
			const post = vi.fn().mockResolvedValue({
				data: { refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] },
			});

			act(() => result.current.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true }));
			await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
			expect(client.isMutating()).toBe(1);
			await act(async () => lookupAnswers[1]('after'));

			await vi.waitFor(() => expect(client.isMutating()).toBe(0));
			expect(client.getQueryState(rowsKey)?.fetchStatus).toBe('fetching');
			expect(client.getQueryData(recordKey)).toBe('after');
		});

		it('drops a count nothing shows, rather than keep its total', async () => {
			vi.spyOn(toast, 'success').mockImplementation(() => '');
			const { client, wrapper } = clientWrapper();
			client.setQueryData(countKey, 21);
			const { result } = renderHook(() => {
				useQuery({ queryKey: countKey, queryFn: () => 20, enabled: false });
				return useInvalidateTableRecords();
			}, { wrapper });
			const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

			act(() => result.current.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: false }));

			await vi.waitFor(() => expect(client.getQueryData(countKey)).toBeUndefined());
		});
	});

	it("drops a closed editor's lookup of the table, so a row reopened later is read again", async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const closedDog = [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]];
		const closedCat = [...searchByIdInvalidationKey('ins-1', 'data', 'cat'), ['a']];
		client.setQueryData(closedDog, 'before');
		client.setQueryData(closedCat, 'cat');
		const { result } = renderHook(() => useInvalidateTableRecords(), { wrapper });
		const post = vi.fn().mockResolvedValue({
			data: { refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] },
		});

		act(() => result.current.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true }));

		await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(client.getQueryState(closedDog)).toBeUndefined();
		expect(client.getQueryData(closedCat)).toBe('cat');
	});

	it("reads only the requested rows' editors again, so a draft in another row's editor survives", async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const closedC = [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), ['c']];
		client.setQueryData(closedC, 'closed');
		const lookupA = vi.fn(async () => 'a');
		const lookupB = vi.fn(async () => 'b');
		const { result } = renderHook(() => ({
			a: useQuery({
				queryKey: [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity(['x', 1])]],
				queryFn: lookupA,
			}),
			b: useQuery({
				queryKey: [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('b')]],
				queryFn: lookupB,
			}),
			mutation: useInvalidateTableRecords(),
		}), { wrapper });
		await vi.waitFor(() => expect(result.current.a.isSuccess && result.current.b.isSuccess).toBe(true));
		const post = vi.fn().mockResolvedValue({
			data: { refreshed_hashes: [['x', 1]], skipped_hashes: [], failed_hashes: [] },
		});

		await act(() =>
			result.current.mutation.mutateAsync({
				...request,
				instanceClient: { post } as never,
				ids: [['x', 1]],
				refresh: true,
			})
		);

		expect(lookupA).toHaveBeenCalledTimes(2);
		expect(lookupB).toHaveBeenCalledTimes(1);
		expect(client.getQueryData(closedC)).toBe('closed');
	});

	it.each(['x', 'record_count'])(
		"leaves an editor's lookup in table %s out of the grid's rereads, though a database named search_by_id gives them one prefix",
		async (lookupTable) => {
			vi.spyOn(toast, 'success').mockImplementation(() => '');
			const { wrapper } = clientWrapper();
			const lookupPost = vi.fn().mockResolvedValue({ data: [{ id: 'b' }] });
			const { result } = renderHook(() => ({
				lookup: useQuery(
					getSearchByIdOptions({
						enabled: true,
						entityId: 'ins-1',
						instanceClient: { post: lookupPost } as never,
						databaseName: 'dog',
						tableName: lookupTable,
						ids: ['b'],
					}),
				),
				mutation: useInvalidateTableRecords(),
			}), { wrapper });
			await vi.waitFor(() => expect(result.current.lookup.isSuccess).toBe(true));
			const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

			await act(() =>
				result.current.mutation.mutateAsync({
					...request,
					databaseName: 'search_by_id',
					instanceClient: { post } as never,
					ids: ['a'],
					refresh: false,
				})
			);
			// the table's reads are read again after the request settles, not before it
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(lookupPost).toHaveBeenCalledTimes(1);
		},
	);

	it('leaves a count of table data in a database named search_by_id alone after a request by conditions on table record_count', async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const { queryKey: otherCount } = getTableRecordCountQueryOptions({
			enabled: true,
			entityId: 'ins-1',
			instanceClient: {} as never,
			databaseName: 'search_by_id',
			tableName: 'data',
		});
		client.setQueryData(otherCount, 21);
		const { result } = renderHook(() => useInvalidateTableRecords(), { wrapper });
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

		await act(() =>
			result.current.mutateAsync({
				...request,
				tableName: 'record_count',
				instanceClient: { post } as never,
				conditions: [{ attribute: 'breed', comparator: 'equals', value: 'Husky' }],
				refresh: false,
			})
		);

		expect(client.getQueryData(otherCount)).toBe(21);
	});

	it('reads every open record again after a request by conditions, since any of them may have matched', async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const closedC = [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), ['c']];
		client.setQueryData(closedC, 'closed');
		const lookupA = vi.fn(async () => 'a');
		const lookupB = vi.fn(async () => 'b');
		const { result } = renderHook(() => ({
			a: useQuery({
				queryKey: [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('a')]],
				queryFn: lookupA,
			}),
			b: useQuery({
				queryKey: [...searchByIdInvalidationKey('ins-1', 'data', 'dog'), [keyIdentity('b')]],
				queryFn: lookupB,
			}),
			mutation: useInvalidateTableRecords(),
		}), { wrapper });
		await vi.waitFor(() => expect(result.current.a.isSuccess && result.current.b.isSuccess).toBe(true));
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

		await act(() =>
			result.current.mutation.mutateAsync({
				...request,
				instanceClient: { post } as never,
				conditions: [{ attribute: 'breed', comparator: 'equals', value: 'Husky' }],
				refresh: false,
			})
		);

		expect(lookupA).toHaveBeenCalledTimes(2);
		expect(lookupB).toHaveBeenCalledTimes(2);
		expect(client.getQueryState(closedC)).toBeUndefined();
	});

	it('tells each table when its own request settles, after the observer has moved on to another', async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { wrapper } = clientWrapper();
		const dogSettled = vi.fn();
		const catSettled = vi.fn();
		const { result } = renderHook(() => {
			useInvalidationSettled('ins-1', 'data', 'dog', dogSettled);
			useInvalidationSettled('ins-1', 'data', 'cat', catSettled);
			return useInvalidateTableRecords();
		}, { wrapper });
		let answerDog!: (value: unknown) => void;
		const dogPost = vi.fn(() => new Promise((resolve) => (answerDog = resolve)));
		const catPost = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['b'], skipped_hashes: [] } });

		act(() =>
			result.current.mutate({ ...request, instanceClient: { post: dogPost } as never, ids: ['a'], refresh: true })
		);
		await vi.waitFor(() => expect(dogPost).toHaveBeenCalled());
		act(() =>
			result.current.mutate({
				...request,
				tableName: 'cat',
				instanceClient: { post: catPost } as never,
				ids: ['b'],
				refresh: false,
			})
		);
		await vi.waitFor(() => expect(catSettled).toHaveBeenCalledTimes(1));
		expect(dogSettled).not.toHaveBeenCalled();

		answerDog({ data: { refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] } });
		await vi.waitFor(() => expect(dogSettled).toHaveBeenCalledTimes(1));
		expect(catSettled).toHaveBeenCalledTimes(1);
	});
});

describe('describeInvalidateResult', () => {
	it('reports a clean invalidation as a success', () => {
		expect(describeInvalidateResult({ invalidated_hashes: ['a', 'b'], skipped_hashes: [] }, 2, false, '"dog"')).toEqual(
			{
				failed: false,
				title: '2 records invalidated in "dog"',
				description: undefined,
			},
		);
	});

	it('names skipped records without calling them a failure', () => {
		const result = describeInvalidateResult({ invalidated_hashes: ['a'], skipped_hashes: ['b'] }, 2, false, '"dog"');
		expect(result.failed).toBe(false);
		expect(result.title).toBe('1 record invalidated in "dog"');
		expect(result.description).toBe('1 record has no cached copy to invalidate.');
	});

	it('reports a refresh that could not reload some records as a failure', () => {
		const result = describeInvalidateResult(
			{ refreshed_hashes: ['a'], skipped_hashes: ['c', 'd'], failed_hashes: ['b'] },
			4,
			true,
			'"dog"',
		);
		expect(result.failed).toBe(true);
		expect(result.description).toBe(
			"Harper refreshed 1 of 4. 1 record didn't finish reloading from the source; Harper's log has the reason. "
				+ '2 records have nothing stored to refresh.',
		);
		expect(
			describeInvalidateResult({ refreshed_hashes: [], failed_hashes: ['a', 'b'] }, 2, true, '"dog"').description,
		).toContain("2 records didn't finish reloading");
	});

	it('reports an invalidation that left some records as they were as a failure', () => {
		const result = describeInvalidateResult(
			{ invalidated_hashes: ['a'], skipped_hashes: [], failed_hashes: ['b', 'c'] },
			3,
			false,
			'"dog"',
		);
		expect(result).toEqual({
			failed: true,
			title: 'Not every record in "dog" was invalidated',
			description: 'Harper invalidated 1 of 3. 2 records were left as they were, because a batch failed or the '
				+ "request ran out of time; Harper's log has the reason.",
		});
	});

	it('counts a request by conditions from the lists Harper answers with', () => {
		expect(
			describeInvalidateResult(
				{ invalidated_hashes: ['a', 'b'], skipped_hashes: ['c'], failed_hashes: [] },
				undefined,
				false,
				'"dog"',
			),
		).toEqual({
			failed: false,
			title: '2 records invalidated in "dog"',
			description: '1 record has no cached copy to invalidate.',
		});
		expect(
			describeInvalidateResult({ refreshed_hashes: ['a'], failed_hashes: ['b'] }, undefined, true, '"dog"')
				.description,
		).toContain('Harper refreshed 1 of 2.');
		expect(
			describeInvalidateResult(
				{ invalidated_hashes: [], skipped_hashes: [], failed_hashes: [] },
				undefined,
				false,
				'"dog"',
			),
		).toEqual({ failed: false, title: 'No cached record in "dog" matches the filter' });
		expect(describeInvalidateResult({ message: 'done' } as never, undefined, false, '"dog"').failed).toBe(true);
	});

	it('reads a refresh from its own list, not the invalidation one', () => {
		expect(describeInvalidateResult({ refreshed_hashes: ['a'], failed_hashes: [] }, 1, true, '"dog"')).toEqual({
			failed: false,
			title: '1 record refreshed in "dog"',
			description: undefined,
		});
		expect(describeInvalidateResult({ invalidated_hashes: ['a'] }, 1, true, '"dog"').failed).toBe(true);
	});

	it('treats a missing, unreadable or miscounted answer as unproven', () => {
		for (
			const [response, recordCount, refresh] of [
				[undefined, 1, false],
				[{ message: 'done' }, 1, false],
				[{ invalidated_hashes: ['a'], skipped_hashes: null }, 1, false],
				[{ refreshed_hashes: ['a'], failed_hashes: 'b' }, 1, true],
				[{ invalidated_hashes: ['a'], failed_hashes: 'b' }, 1, false],
				[{ invalidated_hashes: [], skipped_hashes: [] }, 2, false],
				[{ refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: [] }, 2, true],
				[{ refreshed_hashes: ['a'], skipped_hashes: [], failed_hashes: ['b'] }, 4, true],
				[{ invalidated_hashes: ['a', 'b'], skipped_hashes: [] }, 1, false],
			] as const
		) {
			const result = describeInvalidateResult(response as never, recordCount, refresh, '"dog"');
			expect(result.failed).toBe(true);
			expect(result.description).toContain("didn't report which records");
		}
	});
});
