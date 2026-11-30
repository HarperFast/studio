import { Badge } from '@/components/ui/badge';
import type {
	ChangeRequestPrice,
	ChangeRequestRegion,
	ChangeRequestRegionSide,
	ClusterChangeRequest,
} from '@/features/changeRequests/clusterChangeRequest';
import { PriceDisplay } from '@/features/clusters/upsert/PriceDisplay';
import { pluralize } from '@/lib/pluralize';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function describeSide(side: ChangeRequestRegionSide | null): string {
	if (!side) {
		return 'None';
	}
	const parts = [
		side.planName ?? side.planId,
		side.instances === undefined
			? undefined
			: pluralize(side.instances, 'instance', 'instances'),
	].filter(Boolean);
	return parts.length ? parts.join(', ') : '—';
}

function RegionRows({ regions, showBefore }: { regions: ChangeRequestRegion[]; showBefore: boolean }) {
	return (
		<table className="w-full text-sm">
			<thead className="text-left text-muted-foreground">
				<tr>
					<th scope="col" className="py-1 pr-4 font-normal">Region</th>
					{showBefore && <th scope="col" className="py-1 pr-4 font-normal">Now</th>}
					<th scope="col" className="py-1 font-normal">{showBefore ? 'After' : 'Plan'}</th>
				</tr>
			</thead>
			<tbody>
				{regions.map((region, index) => (
					<tr key={region.regionId ?? `${region.region}-${index}`} className="border-t border-primary/10">
						<th scope="row" className="py-2 pr-4 text-left font-normal">
							{region.region}
							{region.latency && <span className="block text-xs text-muted-foreground">{region.latency}</span>}
						</th>
						{showBefore && <td className="py-2 pr-4">{describeSide(region.before)}</td>}
						<td className="py-2">{describeSide(region.after)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

function ChangePrice({ price, contractedRate }: { price: ChangeRequestPrice | null; contractedRate: boolean }) {
	if (contractedRate || !price) {
		return (
			<p className="text-sm text-muted-foreground">
				{contractedRate
					? 'Billed at your contracted rate.'
					: "Harper Fabric has no price it can show for this change, so it can't be approved here. Ask your agent to prepare it again."}
			</p>
		);
	}
	const { monthlyUsd, previousMonthlyUsd, termMonths, termUsd } = price;
	return (
		<dl>
			<dt className="text-sm text-muted-foreground">Monthly price</dt>
			<dd className="mt-2 font-bold">
				{monthlyUsd > 0
					? (
						<span className="inline-flex items-baseline">
							<PriceDisplay price={monthlyUsd} />
							<span className="text-base font-normal text-muted-foreground">/mo</span>
						</span>
					)
					: <span className="text-4xl text-green">Free</span>}
			</dd>
			{previousMonthlyUsd !== undefined && (
				<dd className="mt-1 text-sm text-muted-foreground">Now {usd.format(previousMonthlyUsd)}/mo</dd>
			)}
			{!!termMonths && termMonths > 1 && termUsd !== undefined && termUsd > 0 && (
				<dd className="mt-3 text-sm leading-relaxed text-muted-foreground">
					Billed as {usd.format(termUsd)} every{' '}
					{pluralize(termMonths, 'month', 'months')}, or sooner if you reach a usage limit.
				</dd>
			)}
		</dl>
	);
}

export function ChangeSummary({ changeRequest, contractedRate }: {
	changeRequest: ClusterChangeRequest;
	contractedRate: boolean;
}) {
	const { kind, clusterName, version, regions, price } = changeRequest;
	const creating = kind === 'CREATE';
	return (
		<div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_16rem]">
			<section aria-label="The change" className="min-w-0">
				<dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm mb-6">
					<dt className="text-muted-foreground">{creating ? 'New cluster' : 'Cluster'}</dt>
					<dd className="break-words">{clusterName ?? '—'}</dd>
					{version && (
						<>
							<dt className="text-muted-foreground">Harper version</dt>
							<dd>{version}</dd>
						</>
					)}
				</dl>
				{regions.length > 0
					? <RegionRows regions={regions} showBefore={!creating} />
					: <p className="text-sm text-muted-foreground">Harper Fabric listed no regions for this change.</p>}
			</section>
			<aside
				aria-label="Price summary"
				className="min-w-0 rounded-2xl border border-primary/15 bg-primary/5 p-6"
			>
				<ChangePrice price={price} contractedRate={contractedRate} />
				{!contractedRate && price && price.monthlyUsd > 0 && (
					<div className="mt-5 border-t border-primary/15 pt-5">
						<Badge variant="warning">Beta pricing subject to change.</Badge>
					</div>
				)}
			</aside>
		</div>
	);
}
