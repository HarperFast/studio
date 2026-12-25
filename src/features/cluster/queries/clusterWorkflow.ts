// Central manager's read-only customer view of a cluster's workflow, `GET /Cluster/<id>/workflow`: the one holding the
// cluster, else the last one that did. Not in the OpenAPI document yet, so the shape is written here.
import { apiClient } from '@/config/apiClient';
import { errorStatus } from '@/lib/errorStatus';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { queryOptions } from '@tanstack/react-query';

export interface ClusterWorkflow {
	id: string;
	type: string;
	/** Active (`PAUSED`, `RUNNING`, …) while it holds the cluster, else how it ended (`SUCCEEDED`, `UNDONE`, `ABANDONED`). */
	status: string;
	phase?: string | null;
	pause?: { reason?: string | null; at?: string | null } | null;
	failedInstanceIds: string[];
	/** A customer-safe sentence central manager composes for a failure. */
	message?: string | null;
	/** A drained restart's only. `finished` counts batches back in the load balancer, so it can trail what has restarted. */
	batches?: { total: number; finished: number };
}

const POLL_MS = 10_000;
export const ENDED_WORKFLOW = ['SUCCEEDED', 'UNDONE', 'ABANDONED'];

function parseBatches(value: unknown): ClusterWorkflow['batches'] {
	const { total, finished } = (value ?? {}) as { total?: unknown; finished?: unknown };
	return Number.isInteger(total) && Number.isInteger(finished) && Number(total) > 0
		? { total: Number(total), finished: Math.min(Math.max(Number(finished), 0), Number(total)) }
		: undefined;
}

/**
 * Keyed by the workflow holding the cluster, so the read starts over when one claims or releases it, and polled only
 * while one holds it. Null is a central manager with no workflow to show: a 404 for a cluster that never had one or that
 * the user can't see, and a 400 from one older than the endpoint, whose operations proxy refuses the path. While a
 * workflow holds the cluster, such an answer is a passing anomaly, so the poll goes on.
 */
export function latestClusterWorkflowQueryOptions(clusterId: string | undefined, heldBy: string | null | undefined) {
	const poll = pollUnlessForbidden(heldBy ? POLL_MS : false);
	return queryOptions({
		queryKey: ['cluster-workflow', clusterId ?? '', heldBy ?? ''],
		queryFn: async (): Promise<ClusterWorkflow | null> => {
			// Callers replace `enabled`, and a refetch or fetchQuery skips it, so the read itself refuses a missing id.
			if (!clusterId) {
				return null;
			}
			let data: unknown;
			try {
				({ data } = await apiClient.get(`/Cluster/${clusterId}/workflow` as '/Cluster/{id}'));
			} catch (error) {
				const status = errorStatus(error);
				if (status === 404 || status === 400) {
					return null;
				}
				throw error;
			}
			const row = data as Partial<ClusterWorkflow> | undefined;
			if (!row?.id || typeof row.status !== 'string') {
				return null;
			}
			return {
				...row,
				failedInstanceIds: Array.isArray(row.failedInstanceIds)
					? row.failedInstanceIds.filter((id) => typeof id === 'string' && id.length > 0)
					: [],
				batches: parseBatches(row.batches),
			} as ClusterWorkflow;
		},
		enabled: !!clusterId,
		retry: false,
		meta: { quietErrors: true, keptOnEntitySignOut: true },
		refetchInterval: poll,
	});
}

/**
 * The same read for a view that says how a workflow ended. Once nothing holds the cluster, one failed read would hide
 * that, and a central manager node that is behind can still answer that it runs, so this asks again.
 */
export function clusterWorkflowOutcomeQueryOptions(clusterId: string | undefined, heldBy: string | null | undefined) {
	const options = latestClusterWorkflowQueryOptions(clusterId, heldBy);
	if (heldBy) { return options; }
	const poll = pollUnlessForbidden(POLL_MS);
	return queryOptions({
		...options,
		retry: retryUnlessRejected(),
		refetchInterval: (query) => {
			const status = query.state.data?.status;
			return !!status && !ENDED_WORKFLOW.includes(status) && poll(query);
		},
	});
}
