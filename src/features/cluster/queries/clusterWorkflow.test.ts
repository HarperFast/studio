import { QueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn());
vi.mock('@/config/apiClient', () => ({ apiClient: { get: apiGet } }));

const { clusterWorkflowOutcomeQueryOptions, latestClusterWorkflowQueryOptions } = await import('./clusterWorkflow');

type PolledQuery = { state: { data?: unknown; error: unknown } };

function axiosErrorWithStatus(status: number): AxiosError {
	const error = new AxiosError(`Request failed with status code ${status}`);
	error.response = { status } as AxiosError['response'];
	return error;
}

const ROW = {
	id: 'wf-1',
	type: 'DELETE_CLUSTER',
	status: 'PAUSED',
	phase: 'run',
	pause: { reason: 'failed', at: '2026-11-06T00:00:00.000Z' },
	failedInstanceIds: ['ins-1', 7, null],
	message: 'Instance ins-1 did not confirm the deletion in time.',
};

function read(clusterId = 'clu-1', heldBy?: string | null) {
	const options = latestClusterWorkflowQueryOptions(clusterId, heldBy);
	return (options.queryFn as () => Promise<unknown>)();
}

function interval(data: unknown, error: unknown = null, heldBy: string | null = 'wf-1') {
	const options = latestClusterWorkflowQueryOptions('clu-1', heldBy);
	return (options.refetchInterval as (query: PolledQuery) => number | false)({ state: { data, error } });
}

afterEach(() => apiGet.mockReset());

describe(latestClusterWorkflowQueryOptions, () => {
	it('reads the customer view of the cluster’s workflow and keeps only string instance ids', async () => {
		apiGet.mockResolvedValue({ data: ROW });
		await expect(read()).resolves.toEqual({ ...ROW, failedInstanceIds: ['ins-1'] });
		expect(apiGet).toHaveBeenCalledWith('/Cluster/clu-1/workflow');
	});

	it('keeps how many batches are finished only when it reads as a count', async () => {
		const batches = async (value: unknown) => {
			apiGet.mockResolvedValue({ data: { ...ROW, batches: value } });
			return (await read() as { batches?: unknown }).batches;
		};
		await expect(batches({ total: 3, finished: 1 })).resolves.toEqual({ total: 3, finished: 1 });
		await expect(batches({ total: 3, finished: 5 })).resolves.toEqual({ total: 3, finished: 3 });
		for (const unusable of [undefined, null, {}, { total: 0, finished: 0 }, { total: '3', finished: 1 }]) {
			await expect(batches(unusable)).resolves.toBeUndefined();
		}
	});

	it('answers null for a 404 (a cluster without a workflow) and for the 400 of a central manager older than the read', async () => {
		apiGet.mockRejectedValue(axiosErrorWithStatus(404));
		await expect(read()).resolves.toBeNull();
		// Before the endpoint, the path falls through to the operations proxy, which refuses its shape.
		apiGet.mockRejectedValue(axiosErrorWithStatus(400));
		await expect(read()).resolves.toBeNull();
	});

	it('polls every 10s while a workflow holds the cluster, a null answer included, and reads once otherwise', () => {
		expect(interval(undefined)).toBe(10_000);
		expect(interval({ ...ROW, failedInstanceIds: [] })).toBe(10_000);
		expect(interval(null)).toBe(10_000);
		expect(interval(undefined, null, null)).toBe(false);
		expect(interval(null, null, null)).toBe(false);
	});

	it('lets any other failure through, quiet to the query client since each notice says what it can, and stops on a 403', async () => {
		apiGet.mockRejectedValue(axiosErrorWithStatus(500));
		await expect(read()).rejects.toThrow('500');
		expect(latestClusterWorkflowQueryOptions('clu-1', null).meta).toEqual({
			quietErrors: true,
			keptOnEntitySignOut: true,
		});
		expect(interval(undefined, axiosErrorWithStatus(403))).toBe(false);
	});

	it('treats a body without an id or status as no workflow', async () => {
		apiGet.mockResolvedValue({ data: { id: 'wf-1' } });
		await expect(read()).resolves.toBeNull();
	});

	it('says how one ended: it retries, and polls on while a node that is behind still says it runs', () => {
		const next = (status: string | null, error: unknown = null, heldBy: string | null = null) => {
			const { refetchInterval } = clusterWorkflowOutcomeQueryOptions('clu-1', heldBy);
			const query = { state: { data: status && { ...ROW, status }, error } };
			return (refetchInterval as unknown as (query: unknown) => number | false)(query);
		};
		expect(next('RUNNING')).toBe(10_000);
		expect(next('RUNNING', axiosErrorWithStatus(403))).toBe(false);
		for (const ended of ['SUCCEEDED', 'UNDONE', 'ABANDONED', null]) {
			expect(next(ended)).toBe(false);
		}
		expect(next('SUCCEEDED', null, 'wf-1')).toBe(10_000);
		const { retry } = clusterWorkflowOutcomeQueryOptions('clu-1', null);
		expect((retry as (count: number, error: unknown) => boolean)(0, axiosErrorWithStatus(502))).toBe(true);
		expect(clusterWorkflowOutcomeQueryOptions('clu-1', 'wf-1').retry).toBe(false);
	});

	it('reads again on the next mount, so a released key does not keep an earlier workflow’s ending', async () => {
		// The upgrade notice reuses the unheld key after a re-run ends; a settled answer there would be the last run's.
		const client = new QueryClient();
		apiGet.mockResolvedValueOnce({ data: { ...ROW, status: 'UNDONE' } });
		apiGet.mockResolvedValueOnce({ data: { ...ROW, id: 'wf-2', status: 'UNDONE' } });
		await client.fetchQuery(latestClusterWorkflowQueryOptions('clu-1', null));
		await expect(client.fetchQuery(latestClusterWorkflowQueryOptions('clu-1', null))).resolves.toMatchObject({
			id: 'wf-2',
		});
	});

	it('drops an empty instance id, which no sentence could name', async () => {
		apiGet.mockResolvedValue({ data: { ...ROW, failedInstanceIds: ['', 'ins-1'] } });
		await expect(read()).resolves.toMatchObject({ failedInstanceIds: ['ins-1'] });
	});

	it('is keyed by the cluster and the workflow holding it, and disabled without a cluster', () => {
		expect(latestClusterWorkflowQueryOptions('clu-1', 'wf-1').queryKey).toEqual(['cluster-workflow', 'clu-1', 'wf-1']);
		expect(latestClusterWorkflowQueryOptions('clu-1', null).queryKey).toEqual(['cluster-workflow', 'clu-1', '']);
		expect(latestClusterWorkflowQueryOptions(undefined, null).enabled).toBe(false);
		expect(latestClusterWorkflowQueryOptions('clu-1', null).enabled).toBe(true);
	});

	it('answers null without a request when fetched without a cluster, which `enabled` cannot stop', async () => {
		const client = new QueryClient();
		await expect(client.fetchQuery(latestClusterWorkflowQueryOptions(undefined, null))).resolves.toBeNull();
		expect(apiGet).not.toHaveBeenCalled();
	});
});
