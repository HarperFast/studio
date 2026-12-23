/** @vitest-environment jsdom */
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { describeError } from '@/react-query/queryClient';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { createElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get, del } = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, delete: del } }));

import {
	onDeleteOrganization,
	OrganizationHasClustersError,
	useDeleteOrganizationMutation,
} from './deleteOrganization';

const DELETED = 'org-deleted';
const ACTIVE = 'Cannot delete organization with active clusters';
const KEPT = 'org-kept';

function refusal(status: number, data: unknown) {
	const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
	return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data,
	});
}

function deferred() {
	let resolve!: (value: { data: unknown }) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<{ data: unknown }>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function seededClient() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	get.mockImplementation(async (url: string) => ({ data: { id: url.split('/').pop(), name: 'Org' } }));
	await client.fetchQuery(getOrganizationQueryOptions(DELETED));
	await client.fetchQuery(getOrganizationQueryOptions(KEPT));
	client.setQueryData([DELETED, 'roles'], []);
	get.mockClear();
	return client;
}

const withClient = (client: QueryClient) => ({ children }: { children: ReactNode }) =>
	createElement(QueryClientProvider, { client }, children);

describe('useDeleteOrganizationMutation', () => {
	beforeEach(() => {
		get.mockReset();
		del.mockReset();
	});

	it('forgets the deleted organization, so its route asks the server instead of serving the cached record', async () => {
		const client = await seededClient();
		del.mockResolvedValue({ data: { id: DELETED, deleted: true } });
		const { result } = renderHook(() => useDeleteOrganizationMutation(), { wrapper: withClient(client) });

		await act(() => result.current.mutateAsync(DELETED));

		expect(client.getQueryCache().findAll({ queryKey: [DELETED] })).toHaveLength(0);
		expect(client.getQueryData([KEPT])).toBeDefined();

		// What `orgLayoutRoute.beforeLoad` does on a back-navigation to the deleted org.
		get.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));
		await expect(client.ensureQueryData(getOrganizationQueryOptions(DELETED))).rejects.toThrow('Forbidden');
		expect(get).toHaveBeenCalledWith(`/Organization/${DELETED}`);
	});

	it('still forgets it when the page unmounts while the delete is in flight', async () => {
		const client = await seededClient();
		const pending = deferred();
		del.mockReturnValue(pending.promise);
		const { result, unmount } = renderHook(() => useDeleteOrganizationMutation(), { wrapper: withClient(client) });

		act(() => result.current.mutate(DELETED));
		unmount();
		await act(async () => {
			pending.resolve({ data: { id: DELETED, deleted: true } });
			await pending.promise;
		});

		await vi.waitFor(() => expect(client.getQueryCache().findAll({ queryKey: [DELETED] })).toHaveLength(0));
	});

	it('leaves the cache alone when the server refuses the delete', async () => {
		const client = await seededClient();
		del.mockRejectedValue(Object.assign(new Error('Cannot delete organization with active clusters'), {
			response: { status: 403 },
		}));
		const { result } = renderHook(() => useDeleteOrganizationMutation(), { wrapper: withClient(client) });

		await act(() => expect(result.current.mutateAsync(DELETED)).rejects.toThrow());

		expect(client.getQueryData([DELETED])).toBeDefined();
		expect(client.getQueryData([DELETED, 'roles'])).toBeDefined();
	});
});

describe(onDeleteOrganization, () => {
	beforeEach(() => {
		del.mockReset();
	});

	it.each([
		['a problem-details body', { type: 'about:blank', code: 'ClientError', title: ACTIVE, status: 403 }],
		['an error body', { error: ACTIVE }],
		['a problem-details body with a generic title', { title: 'Forbidden', detail: ACTIVE, status: 403 }],
		['a plain-text body', ACTIVE],
	])('says to terminate the clusters first when central manager refuses with %s', async (_shape, body) => {
		const refused = refusal(403, body);
		del.mockRejectedValue(refused);

		const error = await onDeleteOrganization('org-a').catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(OrganizationHasClustersError);
		expect((error as Error).cause).toBe(refused);
		expect(describeError(error)).toMatchObject({
			title: 'Error',
			description:
				"Terminate this organization's clusters first. It can't be deleted until every one of them has finished terminating.",
		});
	});

	it.each([
		['a permission refusal', refusal(403, { title: 'Not allowed', status: 403 })],
		['another status with the same words', refusal(409, { title: ACTIVE })],
		['a failure with no answer', new AxiosError('Network Error', 'ERR_NETWORK')],
	])('passes %s through unchanged', async (_which, failure) => {
		del.mockRejectedValue(failure);

		await expect(onDeleteOrganization('org-a')).rejects.toBe(failure);
	});
});
