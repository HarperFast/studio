// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchByIdInvalidationKey } from './getSearchById';
import {
	describeInvalidateResult,
	invalidateTableRecords,
	offersInvalidate,
	supportsInvalidate,
	useInvalidateTableRecords,
	useInvalidationSettled,
	useRecordsBeingInvalidated,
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

	it("lifts Studio's request timeout for a refresh, which Harper bounds itself", async () => {
		const post = vi.fn().mockResolvedValue({ data: { refreshed_hashes: ['a'] } });
		await invalidateTableRecords({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: true });
		expect(post.mock.calls[0][2]).toEqual({ timeout: 0 });
	});
});

describe('useInvalidateTableRecords', () => {
	afterEach(() => vi.restoreAllMocks());

	function renderMutation() {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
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

		expect(invalidatedKeys(invalidated)).toEqual([
			['ins-1', 'data', 'dog'],
			searchByIdInvalidationKey('ins-1', 'data', 'dog'),
			['ins-1', 'data', 'dog', 'record_count'],
		]);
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

		expect(invalidatedKeys(invalidated)).toEqual([
			['ins-1', 'data', 'dog'],
			searchByIdInvalidationKey('ins-1', 'data', 'dog'),
			['ins-1', 'data', 'dog', 'record_count'],
		]);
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
			mutation: useInvalidateTableRecords(),
			dog: useRecordsBeingInvalidated('ins-1', 'data', 'dog'),
			cat: useRecordsBeingInvalidated('ins-1', 'data', 'cat'),
		}), { wrapper });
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
		await vi.waitFor(() => expect(client.invalidateQueries).toHaveBeenCalledTimes(3));

		expect(result.current.dog).toEqual([['a']]);
		expect(result.current.cat).toEqual([]);

		await act(async () => {
			landRefetch();
			await settled;
		});
		await vi.waitFor(() => expect(result.current.dog).toEqual([]));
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
			record: useQuery({ queryKey: ['ins-1', 'search_by_id', 'data', 'dog', ['a']], queryFn: lookup }),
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
		const recordKey = ['ins-1', 'search_by_id', 'data', 'dog', ['a']];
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

	it('counts the table again once a count already running has finished, without holding the request for it', async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const countKey = ['ins-1', 'data', 'dog', 'record_count', 'exact'];
		const countAnswers: ((count: number) => void)[] = [];
		const count = vi.fn(() => new Promise<number>((resolve) => countAnswers.push(resolve)));
		const { result } = renderHook(() => {
			useQuery({ queryKey: countKey, queryFn: count });
			return { mutation: useInvalidateTableRecords(), pending: useRecordsBeingInvalidated('ins-1', 'data', 'dog') };
		}, { wrapper });
		await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1));
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

		act(() =>
			result.current.mutation.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: false })
		);
		await vi.waitFor(() => expect(result.current.pending).toEqual([]));
		expect(count).toHaveBeenCalledTimes(1);

		await act(async () => countAnswers[0](21));
		await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(2));
		await act(async () => countAnswers[1](20));
		await vi.waitFor(() => expect(client.getQueryData(countKey)).toBe(20));
	});

	it("counts a cached table again after the running count, and starts the table's other reads again", async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const countKey = ['ins-1', 'data', 'dog', 'record_count', 'exact'];
		const rowsKey = ['ins-1', 'data', 'dog', 'search_by_conditions'];
		const countAnswers: ((count: number) => void)[] = [];
		const count = vi.fn(() => new Promise<number>((resolve) => countAnswers.push(resolve)));
		const rowAnswers: ((rows: string) => void)[] = [];
		const rows = vi.fn(() => new Promise<string>((resolve) => rowAnswers.push(resolve)));
		const { result } = renderHook(() => {
			useQuery({ queryKey: countKey, queryFn: count });
			useQuery({ queryKey: rowsKey, queryFn: rows });
			return { mutation: useInvalidateTableRecords(), pending: useRecordsBeingInvalidated('ins-1', 'data', 'dog') };
		}, { wrapper });
		await vi.waitFor(() => expect([count.mock.calls.length, rows.mock.calls.length]).toEqual([1, 1]));
		await act(async () => {
			countAnswers[0](21);
			rowAnswers[0]('before');
		});
		await vi.waitFor(() => expect(client.getQueryData(rowsKey)).toBe('before'));
		act(() => {
			void client.refetchQueries({ queryKey: countKey });
			void client.refetchQueries({ queryKey: rowsKey });
		});
		await vi.waitFor(() => expect([count.mock.calls.length, rows.mock.calls.length]).toEqual([2, 2]));
		const post = vi.fn().mockResolvedValue({ data: { invalidated_hashes: ['a'], skipped_hashes: [] } });

		act(() =>
			result.current.mutation.mutate({ ...request, instanceClient: { post } as never, ids: ['a'], refresh: false })
		);
		await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(3));
		await act(async () => rowAnswers[2]('after'));
		await vi.waitFor(() => expect(result.current.pending).toEqual([]));
		expect(count).toHaveBeenCalledTimes(2);

		await act(async () => countAnswers[1](21));
		await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(3));
		await act(async () => countAnswers[2](20));
		await vi.waitFor(() => expect(client.getQueryData(countKey)).toBe(20));
		expect(client.getQueryData(rowsKey)).toBe('after');
	});

	it("drops a closed editor's lookup of the table, so a row reopened later is read again", async () => {
		vi.spyOn(toast, 'success').mockImplementation(() => '');
		const { client, wrapper } = clientWrapper();
		const closedDog = ['ins-1', 'search_by_id', 'data', 'dog', ['a']];
		const closedCat = ['ins-1', 'search_by_id', 'data', 'cat', ['a']];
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
