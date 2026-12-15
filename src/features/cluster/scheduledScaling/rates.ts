import { clusterTotalPrice, monthlyPrice, planTermMonths } from '@/features/clusters/upsert/lib/clusterPrice';
import { RegionLookup } from '@/features/clusters/upsert/lib/regionLookup';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { ScheduledRegionPlan } from '@/integrations/api/cluster/scaleSchedule';

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/**
 * What region plans cost a month, by the cluster editor's own calculation, plan by plan. `undefined` when a plan or
 * region isn't in the catalog any more: a rate missing a part would understate the change.
 */
export function monthlyRate(
	plans: readonly ScheduledRegionPlan[],
	planTypes: readonly SchemaPlan[] | undefined,
	lookup: RegionLookup,
): number | undefined {
	if (!planTypes || !plans.length) { return undefined; }
	let rate = 0;
	for (const planId of new Set(plans.map((plan) => plan.planId))) {
		const plan = planTypes.find((candidate) => candidate.id === planId);
		const group = plans.filter((entry) => entry.planId === planId);
		if (!plan || group.some((entry) => !lookup.has(entry.regionId))) { return undefined; }
		rate += monthlyPrice(clusterTotalPrice(plan, false, 0, group, lookup), planTermMonths(plan));
	}
	return rate;
}

export function formatRate(rate: number | undefined): string {
	return rate === undefined ? '—' : `${USD.format(rate)}/mo`;
}
