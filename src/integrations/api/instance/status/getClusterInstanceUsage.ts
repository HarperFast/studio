import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { queryOptions } from '@tanstack/react-query';

export type UsageMetric = 'cpu' | 'memory';

/**
 * One reading per analytics `node`, which is Harper's hostname: an instance's `replicationFqdn` on Fabric. CPU is in
 * cores used, memory in resident bytes.
 */
export type NodeReadings = Record<string, number>;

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

/** Older builds answer a windowed `get_analytics` by scanning the metric's whole history (harper#1796). */
export function supportsClusterInstanceUsage(harperVersion: string | undefined): boolean {
	if (!harperVersion) {
		return false;
	}
	return wasAReleasedBeforeB('5.2.0', harperVersion)
		|| (harperVersion.startsWith('5.1.') && wasAReleasedBeforeB('5.1.20', harperVersion));
}

/** Each node's CPU time per wall-clock time over the window, in cores. */
export function summarizeCpuUsage(rows: readonly ResourceUsageRow[]): NodeReadings {
	const cpu = new Map<string, { weighted: number; weight: number }>();
	for (const row of rows) {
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
	return Object.fromEntries([...cpu].map(([node, { weighted, weight }]) => [node, weighted / weight]));
}

/** Each node's newest resident memory sample, in bytes. */
export function summarizeMemoryUsage(rows: readonly MainThreadRow[]): NodeReadings {
	const rss = new Map<string, { id: number; bytes: number }>();
	for (const row of rows) {
		if (!row.node || !Number.isFinite(row.rss) || !Number.isFinite(row.id)) {
			continue;
		}
		const latest = rss.get(row.node);
		if (!latest || row.id > latest.id) {
			rss.set(row.node, { id: row.id, bytes: row.rss! });
		}
	}
	return Object.fromEntries([...rss].map(([node, { bytes }]) => [node, bytes]));
}

const metricReads = {
	cpu: {
		metric: 'resource-usage',
		get_attributes: ['id', 'node', 'cpuUtilization', 'period'],
		summarize: summarizeCpuUsage,
	},
	memory: {
		metric: 'main-thread-utilization',
		get_attributes: ['id', 'node', 'rss'],
		summarize: summarizeMemoryUsage,
	},
} as const;

/**
 * One metric for every node, in one request a minute. `replicated: true` fans it out to every node, so the caller
 * must check that every node passes `supportsClusterInstanceUsage` first. Each metric is its own query so a failure
 * retries only that metric's fan-out and leaves the other's readings up.
 */
export function getClusterInstanceUsageQueryOptions(
	{ entityId, instanceClient }: InstanceClientIdConfig,
	usageMetric: UsageMetric,
	enabled: boolean,
) {
	const { summarize, ...read } = metricReads[usageMetric];
	return queryOptions({
		queryKey: ['cluster_instance_usage', entityId, usageMetric] as const,
		enabled,
		staleTime: 30_000,
		refetchInterval: pollUnlessForbidden(POLL_INTERVAL_MS),
		retry: retryUnlessRejected(1),
		throwOnError: false,
		// The table shows a failed read in its cells; a toast every minute would repeat it.
		meta: { quietErrors: true },
		queryFn: async ({ signal }): Promise<NodeReadings> => {
			const end_time = Date.now();
			const { data } = await instanceClient.post<Array<ResourceUsageRow & MainThreadRow>>('/', {
				operation: 'get_analytics',
				...read,
				start_time: end_time - USAGE_WINDOW_MS,
				end_time,
				replicated: true,
			}, { signal });
			return summarize(data ?? []);
		},
	});
}
