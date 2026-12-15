import { apiClient } from '@/config/apiClient';
import type { ClusterLinks, ClusterUpgrade, UpgradeCycle, UpgradeSchedule } from '@/features/upgrades/types';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions } from '@tanstack/react-query';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const SCHEDULE_REFETCH_MS = 5 * 60_000;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/**
 * A yes older than three missed refetches no longer counts: a failing read is not a no, but it stops being a yes.
 */
const SCHEDULE_MAX_AGE_MS = 3 * SCHEDULE_REFETCH_MS;

/** Whether a schedule answer read at `updatedAt` still says the organization's automatic upgrades are on. */
export function upgradesOnAt(schedule: UpgradeSchedule | null | undefined, updatedAt: number, now: number): boolean {
	return Boolean(schedule) && now - updatedAt < SCHEDULE_MAX_AGE_MS;
}

/**
 * The gate for every automatic-upgrade screen (docs/automatic-upgrades.md). Central manager answers 404 until a live
 * mode covers the organization's track, and so does one that predates the route; 403 is an inactive account. Both are
 * the "off" answer, so they resolve to null rather than failing: nothing is toasted and nothing retries.
 */
export function upgradeScheduleQueryOptions(organizationId: string | undefined) {
	return queryOptions({
		queryKey: ['upgrade-schedule', organizationId ?? ''],
		queryFn: async (): Promise<UpgradeSchedule | null> => {
			if (!organizationId) { return null; }
			try {
				const { data } = await apiClient.get('/UpgradeSchedule/', { params: { organizationId } });
				// Anything but the schedule's shape (a proxy's page, an empty body) is neither yes nor no: a failed read.
				if (
					!isRecord(data) || data.organizationId !== organizationId || typeof data.track !== 'string'
					|| !Array.isArray(data.upcoming)
				) { throw new Error("The upgrade schedule answer wasn't in a form Studio recognizes."); }
				return {
					...(data as unknown as UpgradeSchedule),
					upcoming: (data.upcoming as unknown[]).filter((month) =>
						isRecord(month) && typeof month.month === 'string' && MONTH.test(month.month)
					) as unknown as UpgradeSchedule['upcoming'],
					blackouts: Array.isArray(data.blackouts)
						? (data.blackouts as unknown[]).filter(isRecord) as unknown as UpgradeSchedule['blackouts']
						: [],
				};
			} catch (error) {
				const status = errorStatus(error);
				if (status === 404 || status === 403) { return null; }
				throw error;
			}
		},
		enabled: !!organizationId,
		staleTime: 60_000,
		// Central manager can turn the mode off while a page stays open; a 404 then replaces the cached answer.
		refetchInterval: SCHEDULE_REFETCH_MS,
		meta: { quietErrors: true },
	});
}

/**
 * The organization's live cycles, newest first, each with only that organization's clusters. Read as a list rather than
 * by id: a free-tier round is one cycle shared by many organizations, and the by-id read answers it for whichever of the
 * user's organizations central manager tries first, which need not be the page's.
 */
export function upgradeCyclesQueryOptions(organizationId: string | undefined, cycleId?: string) {
	return queryOptions({
		// Keyed by the cycle the page looks for too, so a schedule that names a newer cycle reads the list again.
		queryKey: ['upgrade-cycles', organizationId ?? '', cycleId ?? ''],
		queryFn: async ({ signal }): Promise<UpgradeCycle[] | null> => {
			if (!organizationId) { return null; }
			try {
				const { data } = await apiClient.get('/UpgradeCycle/', { params: { organizationId }, signal });
				// Not a 404, so not "off": an answer the page cannot read.
				if (!Array.isArray(data)) {
					throw new Error("The answer wasn't in a form Studio recognizes. Try again in a few minutes.");
				}
				return data.filter(isRecord).map((cycle) => ({
					...(cycle as unknown as UpgradeCycle),
					clusters: Array.isArray(cycle.clusters)
						? (cycle.clusters as unknown[]).filter(isRecord) as unknown as ClusterUpgrade[]
						: [],
				}));
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		enabled: !!organizationId,
		staleTime: 30_000,
		// A shared round can list this organization's rows only after the schedule names it.
		refetchInterval: 60_000,
		meta: { quietErrors: true },
	});
}

/** A cluster's upgrades, newest first; null while central manager answers 404 (upgrades off for its organization). */
export function clusterUpgradesQueryOptions(clusterId: string | undefined, enabled: boolean) {
	return queryOptions({
		queryKey: ['cluster-upgrades', clusterId ?? ''],
		queryFn: async (): Promise<ClusterUpgrade[] | null> => {
			if (!clusterId) { return null; }
			try {
				const { data } = await apiClient.get(
					`/Cluster/${encodeURIComponent(clusterId)}/upgrades` as '/Cluster/{id}/upgrades',
				);
				return Array.isArray(data) ? (data as ClusterUpgrade[]) : [];
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		enabled: !!clusterId && enabled,
		meta: { keptOnEntitySignOut: true },
	});
}

export function linkedClustersQueryOptions(clusterId: string | undefined, enabled: boolean) {
	return queryOptions({
		queryKey: ['cluster-links', clusterId ?? ''],
		queryFn: async (): Promise<ClusterLinks> => {
			const { data } = await apiClient.get(
				`/Cluster/${encodeURIComponent(clusterId ?? '')}/linkedClusters` as '/Cluster/{id}/linkedClusters',
			);
			const links = isRecord(data) ? data : {};
			return {
				production: isRecord(links.production) ? (links.production as unknown as ClusterLinks['production']) : null,
				stage: isRecord(links.stage) ? (links.stage as unknown as ClusterLinks['stage']) : null,
			};
		},
		enabled: !!clusterId && enabled,
		meta: { keptOnEntitySignOut: true },
	});
}

export type LinkableCluster = NonNullable<
	Awaited<ReturnType<typeof fetchLinkableClusters>>
>[number];

async function fetchLinkableClusters(clusterId: string) {
	const { data } = await apiClient.get(
		`/Cluster/${encodeURIComponent(clusterId)}/linkableClusters` as '/Cluster/{id}/linkableClusters',
	);
	return Array.isArray(data)
		? data.filter((cluster): cluster is typeof cluster & { id: string } => typeof cluster?.id === 'string')
		: [];
}

export function linkableClustersQueryOptions(clusterId: string | undefined, enabled: boolean) {
	return queryOptions({
		queryKey: ['cluster-linkable', clusterId ?? ''],
		queryFn: () => fetchLinkableClusters(clusterId ?? ''),
		enabled: !!clusterId && enabled,
		meta: { keptOnEntitySignOut: true },
	});
}

/**
 * The organization's members by user ID, as a name to show for who changed something (central manager records the
 * user ID). Its own key and quiet: a reader without access to the organization's roles falls back to a description.
 */
export function organizationMemberNamesQueryOptions(organizationId: string, enabled: boolean) {
	return queryOptions({
		queryKey: ['organization-member-names', organizationId],
		queryFn: async (): Promise<Map<string, string>> => {
			const { data } = await apiClient.get(`/OrganizationRole/${organizationId}` as '/OrganizationRole/');
			const names = new Map<string, string>();
			for (const role of Array.isArray(data) ? data : []) {
				for (const member of Array.isArray(role?.users) ? role.users : []) {
					if (typeof member?.id !== 'string') { continue; }
					const name = [member.firstname, member.lastname].filter(Boolean).join(' ').trim();
					names.set(member.id, name || member.email || '');
				}
			}
			return names;
		},
		enabled,
		retry: false,
		staleTime: 5 * 60_000,
		meta: { quietErrors: true },
	});
}

export function organizationLinksQueryOptions(organizationId: string | undefined, enabled: boolean) {
	return queryOptions({
		queryKey: ['organization-links', organizationId ?? ''],
		queryFn: async () => {
			const { data } = await apiClient.get('/OrganizationLink/', { params: { organizationId } });
			return Array.isArray(data)
				? data.filter((link): link is typeof link & { organizationId: string } =>
					typeof link?.organizationId === 'string'
				)
				: [];
		},
		enabled: !!organizationId && enabled,
		meta: { quietErrors: true },
	});
}
