import { METRIC_LABEL } from '@/features/cluster/components/UsageMeter';
import {
	type ClusterUsageRegion,
	formatCycleDate,
	type OverageCause,
	type TopUp,
} from '@/integrations/api/cluster/getClusterUsage';
import type { PastCycleRegion } from '@/integrations/api/cluster/getClusterUsageHistory';
import { toUSD } from '@/lib/toUSD';

/**
 * What a region has cost this cycle so far, the plan and the overage broken out. Nothing for a region
 * that is never billed: its cycle total is 0, and "$0.00" would read as a free plan.
 */
export function RegionCycleCost({ region }: { region: ClusterUsageRegion }) {
	if (!((region.cycleUsd ?? 0) > 0)) { return null; }
	const topUps = region.topUpCount ?? 0;
	return (
		<dl className="mt-5 rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm">
			<div className="flex items-baseline justify-between gap-3">
				<dt className="font-medium text-foreground">This cycle so far</dt>
				<dd className="font-medium text-foreground tabular-nums">{toUSD(region.cycleUsd ?? 0)}</dd>
			</div>
			<div className="mt-1.5 flex items-baseline justify-between gap-3 text-muted-foreground">
				<dt>Plan</dt>
				<dd className="tabular-nums">{toUSD(region.planUsd ?? 0)}</dd>
			</div>
			{topUps > 0 && (
				<>
					<div className="mt-1 flex items-baseline justify-between gap-3 text-muted-foreground">
						<dt>Overage</dt>
						<dd className="tabular-nums">{toUSD(region.overageUsd ?? 0)}</dd>
					</div>
					{region.topUps
						? <OverageExplained region={region} />
						: (
							<p className="mt-1.5 text-xs text-muted-foreground">
								{overageDetail(topUps, region.overageSince ?? null, region.expiresAt)}
							</p>
						)}
				</>
			)}
		</dl>
	);
}

function OverageExplained({ region }: { region: ClusterUsageRegion }) {
	const cause = region.overageCause;
	const meter = cause?.metric && METRIC_LABEL[cause.metric] ? `${METRIC_LABEL[cause.metric]} ` : '';
	const ranOutAt = cause?.ranOutAt ?? region.overageSince ?? null;
	return (
		<div className="mt-2 text-xs text-muted-foreground">
			<p>
				Your plan&rsquo;s{' '}
				{meter}allowance ran out{ranOutAt ? ` on ${formatCycleDate(ranOutAt)}` : ''}. Your cluster kept running on extra
				capacity, charged at your plan&rsquo;s rate for the share of it you use, and billed at renewal{region.expiresAt
					? ` on ${formatCycleDate(region.expiresAt)}`
					: ''}.
			</p>
			<TopUpList topUps={region.topUps ?? []} />
		</div>
	);
}

function TopUpList({ topUps }: { topUps: TopUp[] }) {
	if (topUps.length === 0) { return null; }
	return (
		<ul aria-label="Extra capacity" className="mt-1.5 space-y-0.5">
			{topUps.map((topUp, index) => (
				<li key={`${topUp.createdAt}-${index}`} className="flex items-baseline justify-between gap-3">
					<span>
						{topUp.createdAt ? `${formatCycleDate(topUp.createdAt)} · ` : ''}extra capacity
						{causeMeter(topUp.cause) ? ` after ${causeMeter(topUp.cause)} ran out` : ''}, {shareUsed(topUp.usedShare)}
					</span>
					<span className="tabular-nums">{toUSD(topUp.chargeUsd)}</span>
				</li>
			))}
		</ul>
	);
}

/** Never "billed" or "paid": CM records what it charged, not what was collected. */
export function PastRegionCost({ region }: { region: PastCycleRegion }) {
	if (!(region.cycleUsd > 0)) { return null; }
	const cause = region.overageCause;
	const meter = cause?.metric && METRIC_LABEL[cause.metric] ? `${METRIC_LABEL[cause.metric]} ` : '';
	return (
		<dl className="mt-4 rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm">
			<div className="flex items-baseline justify-between gap-3">
				<dt className="font-medium text-foreground">Charges</dt>
				<dd className="font-medium text-foreground tabular-nums">{toUSD(region.cycleUsd)}</dd>
			</div>
			<div className="mt-1.5 flex items-baseline justify-between gap-3 text-muted-foreground">
				<dt>Plan</dt>
				<dd className="tabular-nums">{toUSD(region.planUsd)}</dd>
			</div>
			{region.topUpCount > 0 && (
				<>
					<div className="mt-1 flex items-baseline justify-between gap-3 text-muted-foreground">
						<dt>Overage</dt>
						<dd className="tabular-nums">{toUSD(region.overageUsd)}</dd>
					</div>
					<div className="mt-2 text-xs text-muted-foreground">
						<p>
							Your plan&rsquo;s{' '}
							{meter}allowance ran out{cause?.ranOutAt ? ` on ${formatCycleDate(cause.ranOutAt)}` : ''}. Your cluster
							kept running on extra capacity, charged at your plan&rsquo;s rate for the share of it used.
						</p>
						<TopUpList topUps={region.topUps} />
					</div>
				</>
			)}
			{region.estimated && (
				<p className="mt-2 text-xs text-muted-foreground">
					Estimated at the plan&rsquo;s current price: some of this cycle&rsquo;s charges weren&rsquo;t recorded.
				</p>
			)}
			{region.uninvoicedBlockCount > 0 && <p className="mt-2 text-xs text-muted-foreground">Not on an invoice yet.</p>}
		</dl>
	);
}

function causeMeter(cause: OverageCause | null | undefined): string | null {
	return cause?.metric ? (METRIC_LABEL[cause.metric] ?? null) : null;
}

/**
 * "8 extra blocks this cycle · latest: Reads ran out Dec 14". The latest cause is the server's, never an older
 * top-up's standing in for an unknown one; a server that predates it gets the count alone.
 */
export function topUpSummary(
	{ topUpCount, latestOverageCause }: { topUpCount?: number; latestOverageCause?: OverageCause | null },
	period: string,
): string | null {
	const count = topUpCount ?? 0;
	if (count === 0) { return null; }
	const blocks = `${count} extra ${count === 1 ? 'block' : 'blocks'} ${period}`;
	const meter = causeMeter(latestOverageCause);
	if (!meter) { return blocks; }
	const at = latestOverageCause?.ranOutAt ? ` ${formatCycleDate(latestOverageCause.ranOutAt)}` : '';
	return `${blocks} · latest: ${meter} ran out${at}`;
}

function shareUsed(share: number): string {
	if (share >= 1) { return 'fully used'; }
	if (!(share > 0)) { return 'not used'; }
	return `${Math.max(1, Math.round(share * 100))}% used`;
}

function overageDetail(topUps: number, since: string | null, renewsAt: string | null): string {
	return [
		`${topUps} ${topUps === 1 ? 'top-up' : 'top-ups'}${since ? ` since ${formatCycleDate(since)}` : ''}`,
		renewsAt ? `billed at renewal on ${formatCycleDate(renewsAt)}` : 'billed at renewal',
	].join(' · ');
}

export function ClusterCycleCost(
	{ usage }: { usage: { planUsd?: number; overageUsd?: number; cycleUsd?: number } },
) {
	if (!((usage.cycleUsd ?? 0) > 0)) { return null; }
	const overage = usage.overageUsd ?? 0;
	return (
		<section aria-label="This cycle so far" className="mt-4 rounded-xl border border-border bg-muted/30 px-5 py-4">
			<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">This cycle so far</p>
			<p className="mt-1 text-3xl font-light text-foreground tabular-nums">{toUSD(usage.cycleUsd ?? 0)}</p>
			<p className="mt-1 text-sm text-muted-foreground">
				{toUSD(usage.planUsd ?? 0)} plan{overage > 0 ? ` + ${toUSD(overage)} overage, billed at renewal` : ''}
			</p>
		</section>
	);
}

export function cycleCostSummary(
	{ cycleUsd, overageUsd }: { cycleUsd?: number; overageUsd?: number },
): string | null {
	if (!((cycleUsd ?? 0) > 0)) { return null; }
	const overage = overageUsd ?? 0;
	return `${toUSD(cycleUsd ?? 0)} this cycle so far${overage > 0 ? `, ${toUSD(overage)} of it overage` : ''}`;
}
