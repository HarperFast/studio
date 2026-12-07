import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { queryOptions } from '@tanstack/react-query';

/** One node's recent resource use, from its own `hdb_analytics` rows. */
export interface NodeUsage {
	/** CPU time per wall-clock time over the window, in cores: 0.5 is half of one core. */
	cpuCoresUsed?: number;
	/** The Harper process's resident memory at its latest sample, in bytes. */
	rssBytes?: number;
}

/** Keyed by the analytics `node`, which is Harper's hostname: an instance's `replicationFqdn` on Fabric. */
export type ClusterInstanceUsage = Record<string, NodeUsage>;

interface ResourceUsageRow {
	id: number;
	node?: string;
	cpuUtilization?: number;
	period?: number;
}

interface MainThreadRow {
	id: number;
	node?: string;
	rss?: number;
}

/** Harper aggregates analytics about once a minute, so a 5-minute window holds a few samples per node. */
export const USAGE_WINDOW_MS = 5 * 60_000;
const POLL_INTERVAL_MS = 60_000;

/**
 * Before these builds a time-windowed `get_analytics` walked the metric index rather than the window, decoding the
 * metric's whole history (up to a year of rows) on every call (harper#1796). The fix shipped in 5.2.0 and was
 * backported to 5.1.20. Older 5.2.0 prereleases are treated as unfixed.
 */
export function supportsClusterInstanceUsage(harperVersion: string | undefined): boolean {
	if (!harperVersion) {
		return false;
	}
	return wasAReleasedBeforeB('5.2.0', harperVersion)
		|| (harperVersion.startsWith('5.1.') && wasAReleasedBeforeB('5.1.20', harperVersion));
}

export function summarizeClusterInstanceUsage(
	resourceRows: readonly ResourceUsageRow[],
	mainThreadRows: readonly MainThreadRow[],
): ClusterInstanceUsage {
	const cpu = new Map<string, { weighted: number; weight: number }>();
	for (const row of resourceRows) {
		if (!row.node || !Number.isFinite(row.cpuUtilization)) {
			continue;
		}
		// `cpuUtilization` is rounded per aggregation cycle and cycles differ in length, so weight each by its period.
		const weight = Number.isFinite(row.period) && row.period! > 0 ? row.period! : POLL_INTERVAL_MS;
		const entry = cpu.get(row.node) ?? { weighted: 0, weight: 0 };
		entry.weighted += row.cpuUtilization! * weight;
		entry.weight += weight;
		cpu.set(row.node, entry);
	}
	const rss = new Map<string, { id: number; bytes: number }>();
	for (const row of mainThreadRows) {
		if (!row.node || !Number.isFinite(row.rss)) {
			continue;
		}
		const latest = rss.get(row.node);
		if (!latest || row.id > latest.id) {
			rss.set(row.node, { id: row.id, bytes: row.rss! });
		}
	}
	const usage: ClusterInstanceUsage = {};
	for (const [node, { weighted, weight }] of cpu) {
		usage[node] = { cpuCoresUsed: weighted / weight };
	}
	for (const [node, { bytes }] of rss) {
		usage[node] = { ...usage[node], rssBytes: bytes };
	}
	return usage;
}

/**
 * Every node's CPU and memory in two requests per minute, however many instances the cluster has. `replicated: true`
 * matters: Fabric doesn't replicate `hdb_analytics`, so without it the answer holds only the node the proxy picked.
 * Harper skips that fan-out when the table does replicate. Each node then reads only the window's rows, by primary
 * key, and only on a version `supportsClusterInstanceUsage` accepts; the fan-out reaches every node, so the caller
 * must check them all.
 */
export function getClusterInstanceUsageQueryOptions(
	{ entityId, instanceClient }: InstanceClientIdConfig,
	enabled: boolean,
) {
	return queryOptions({
		queryKey: ['cluster_instance_usage', entityId] as const,
		enabled,
		staleTime: 30_000,
		refetchInterval: pollUnlessForbidden(POLL_INTERVAL_MS),
		retry: retryUnlessRejected(1),
		throwOnError: false,
		// The table shows a failed read in its cells; a toast every minute would repeat it.
		meta: { quietErrors: true },
		queryFn: async ({ signal }) => {
			const end_time = Date.now();
			const window = { start_time: end_time - USAGE_WINDOW_MS, end_time, replicated: true };
			const [resourceUsage, mainThread] = await Promise.all([
				instanceClient.post<ResourceUsageRow[]>('/', {
					operation: 'get_analytics',
					metric: 'resource-usage',
					get_attributes: ['id', 'node', 'cpuUtilization', 'period'],
					...window,
				}, { signal }),
				instanceClient.post<MainThreadRow[]>('/', {
					operation: 'get_analytics',
					metric: 'main-thread-utilization',
					get_attributes: ['id', 'node', 'rss'],
					...window,
				}, { signal }),
			]);
			return summarizeClusterInstanceUsage(resourceUsage.data ?? [], mainThread.data ?? []);
		},
	});
}
