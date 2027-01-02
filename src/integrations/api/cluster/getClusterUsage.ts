import { apiClient } from '@/config/apiClient';
import type { ClusterGrant } from '@/integrations/api/api.patch';
import { queryOptions, useQuery } from '@tanstack/react-query';

// Response of central-manager's GET /Cluster/:id/usage (HarperFast/central-manager#503).
// Quota is enforced per region, so per-region `metrics` are the real meters; `totals` carries absolute
// consumption only (no cluster-wide ceiling), and `mostConstrained` is the single tightest region×metric.

export interface UsageValue {
	used: number;
	/** null when `unlimited` OR `!limitKnown` */
	limit: number | null;
	/** plan grants no ceiling (server sentinel -1) */
	unlimited: boolean;
	/** false when the plan couldn't be resolved — render "—", never "Unlimited" */
	limitKnown: boolean;
}

export interface UsageMetrics {
	reads: UsageValue;
	readBytes: UsageValue;
	writes: UsageValue;
	writeBytes: UsageValue;
	realTimeMessages: UsageValue;
	realTimeBytes: UsageValue;
	cpuTimeHours: UsageValue;
	storageBytes: UsageValue;
}

export type UsageMetricKey = keyof UsageMetrics;

/** What ran a block out: its most-used meter and when it was spent, inferred by the server. */
export interface OverageCause {
	metric: UsageMetricKey | null;
	ranOutAt: string | null;
}

export interface TopUp {
	createdAt: string | null;
	usedShare: number;
	chargeUsd: number;
	/** The block spent just before it was minted; null when unknown. Absent from a server that predates it. */
	cause?: OverageCause | null;
}

/**
 * One throughput ceiling: a metered value minus `used`, sharing its exact three states — a finite
 * `limit`, `unlimited` (the plan grants no ceiling), or `!limitKnown`, rendered "—". Deriving it from
 * `UsageValue` is what lets one formatter take a metric ceiling and a rate ceiling alike. Never a
 * sentinel: the -1 the unlimited plans store is resolved server-side.
 */
export type UsageRateLimit = Omit<UsageValue, 'used'>;

/**
 * EFFECTIVE per-region ceilings, not a copy of the plan row: the endpoint resolves the -1 sentinel and
 * scales the tier-dependent ceilings (reads, read bandwidth, real-time, TLS) by the region's purchased
 * block multiplier, so these are the region's real numbers rather than one block's
 * (HarperFast/central-manager#635). `null` means the plan declares no such ceiling, and the UI drops
 * the row instead of inventing one.
 *
 * A server that predates that normalization sends bare numbers here; with no `limitKnown`/`unlimited`
 * flags to trust they render as "—", never as a real (understated) ceiling. See `rateRowsFrom`.
 */
export interface UsageRateLimits {
	readsPerMinute: UsageRateLimit | null;
	readsPerMinuteBytes: UsageRateLimit | null;
	writesPerMinute: UsageRateLimit | null;
	writesPerMinuteBytes: UsageRateLimit | null;
	realTimeDeliveriesPerMinute: UsageRateLimit | null;
	realTimeDeliveryBytesPerMinute: UsageRateLimit | null;
	tlsHandshakes: UsageRateLimit | null;
}

export interface UsageResourcesPerInstance {
	storageGb?: number | null;
	memoryMb?: number | null;
	cpuCores?: number | null;
	threads?: number | null;
	readIopsLimit?: number | null;
	writeIopsLimit?: number | null;
}

export interface ClusterUsageRegion {
	region: string | null;
	regionIds: string[];
	planId: string | null;
	planName: string | null;
	planLevel: number | null;
	expiresAt: string | null;
	/** active = live quota; exhausted = burned through (re-billing); lapsed = expired/not-renewed */
	status: 'active' | 'exhausted' | 'lapsed';
	activeBlockCount: number;
	metrics: UsageMetrics;
	/**
	 * Every block in this region group's cohort that carries one — historical, not just the live
	 * blocks, because "what was this charged" is a question about the past. Joins to GET
	 * /Invoice/{organizationId}. Empty wherever invoicing has never run.
	 */
	stripeInvoiceIds?: string[];
	/**
	 * Blocks stamped `nonBillableReason` — covered by a non-Stripe grant at the time, and never to be
	 * invoiced. Per block and historical, so a cluster that converted to paid still reports its
	 * comped past here rather than as pending. Read THIS, never the cluster's current grant source,
	 * to say whether an empty invoice list is "never billable" or "not yet".
	 */
	nonBillableBlockCount?: number;
	/** Blocks with no invoice id and no stamp: billable, invoicing simply has not run yet. */
	uninvoicedBlockCount?: number;
	/**
	 * What the region costs for the period in force, in USD (HarperFast/central-manager#895): the plan's
	 * blocks, the overage its top-ups have drawn so far, and the two together. A block that is never
	 * billed (comped, contracted, trial) counts nothing, so 0 means there is nothing to charge. Absent
	 * from a server that predates them.
	 */
	planUsd?: number;
	overageUsd?: number;
	cycleUsd?: number;
	/** This cycle's top-ups: blocks minted after the plan's own ran out, billed at renewal. */
	topUpCount?: number;
	/** When the first of them was minted. */
	overageSince?: string | null;
	/** The meter that ran the plan's allowance out, and when; null without overage. */
	overageCause?: OverageCause | null;
	/** The newest top-up's cause; null when unknown. Absent from a server that predates it. */
	latestOverageCause?: OverageCause | null;
	/** Each top-up in mint order: the share of it used and its charge, which sum to `overageUsd`. */
	topUps?: TopUp[];
	rateLimits: UsageRateLimits | null;
	resourcesPerInstance: UsageResourcesPerInstance | null;
}

/** Absolute consumption summed across regions — no ceiling of any kind. */
export type UsageTotals = Record<UsageMetricKey, { used: number }>;

export interface MostConstrained {
	metric: UsageMetricKey;
	region: string | null;
	regionIds: string[];
	used: number;
	limit: number;
	utilization: number;
}

export interface ClusterUsage {
	clusterId: string;
	selfManaged: boolean;
	renewsAt: string | null;
	totals: UsageTotals | null;
	mostConstrained: MostConstrained | null;
	regions: ClusterUsageRegion[];
	/** The regions' amounts summed; see ClusterUsageRegion. */
	planUsd?: number;
	overageUsd?: number;
	cycleUsd?: number;
}

export function getClusterUsageQueryOptions(clusterId?: string) {
	return queryOptions({
		queryKey: ['clusterUsage', clusterId],
		queryFn: async (): Promise<ClusterUsage> => {
			// Not in the generated OpenAPI types yet (sub-path of /Cluster/{id}); typed by hand above.
			const { data } = await apiClient.get(`/Cluster/${clusterId}/usage` as never);
			return data as ClusterUsage;
		},
		enabled: !!clusterId,
		// Usage lags to the instance-reporting cadence, so it doesn't need to be fresh-to-the-second.
		staleTime: 60_000,
		meta: { keptOnEntitySignOut: true },
	});
}

export function useClusterUsage(clusterId?: string) {
	return useQuery(getClusterUsageQueryOptions(clusterId));
}

/**
 * "Standard plan · renews Aug 12" — the cluster-wide summary line above the overview meters.
 *
 * Neither fact is cluster-wide unless the regions agree on it: a cluster can run a different current plan
 * per region, and `renewsAt` is the EARLIEST expiry among the active ones. So the plan is named only when
 * every region names the same one, and with more than one region the date is labelled "next renewal"
 * rather than asserting the whole cluster renews then. The per-region truth is on the Usage tab.
 */
export function usageSubtitle(data: ClusterUsage, grant?: ClusterGrant | null): string {
	const { regions } = data;
	const uniformPlanName = regions.every((r) => r.planName === regions[0]?.planName) ? regions[0]?.planName : null;
	const cycle = data.renewsAt ? cycleEnd(data.renewsAt, grant) : null;
	return [
		uniformPlanName ? `${uniformPlanName} plan` : null,
		cycle
			? `${cycle.ends ? 'ends' : regions.length > 1 ? 'next renewal' : 'renews'} ${formatCycleDate(cycle.at)}`
			: null,
	].filter(Boolean).join(' · ');
}

/**
 * Whether a cycle ending at `expiresAt` is the last before the cluster's live grant ends, and the date to show.
 *
 * A trial's block expiry is its end, and nothing is bought after it. A comp's last block reads its own date, which
 * after a switch from paid can fall after the comp's end, when the cluster stops; a comp the customer keeps renews
 * as paid. "Renews" would promise a continuation the server does not project.
 */
export function cycleEnd(expiresAt: string, grant?: ClusterGrant | null): { ends: boolean; at: string } {
	if (!grant || grant.continueAsPaid) { return { ends: false, at: expiresAt }; }
	const endsAt = grant.endsAt ? new Date(grant.endsAt) : null;
	const lastCycle = !!endsAt && !Number.isNaN(endsAt.getTime())
		&& new Date(expiresAt).getTime() >= endsAt.getTime();
	if (grant.source === 'trial') { return { ends: true, at: lastCycle ? grant.endsAt! : expiresAt }; }
	if (!grant.isActive) { return { ends: false, at: expiresAt }; }
	return lastCycle ? { ends: true, at: grant.endsAt! } : { ends: false, at: expiresAt };
}

const CYCLE_DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export function formatCycleDate(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? '—' : CYCLE_DAY.format(date);
}
