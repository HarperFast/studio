import { SchemaPlan } from '@/integrations/api/api.gen';
import { isPositive } from '@/lib/types/isPositive';
import { planBlocks, RegionLookup } from './regionLookup';

/**
 * What a cluster on `plan` costs for one plan term: the cluster editor's price summary, and the rates Scheduled
 * scaling shows before and after a scale-up. A catalog tier is priced by its instance pairs, an organization region by
 * the blocks its units buy, a self-hosted cluster by its registered instances. A region the lookup can't resolve
 * adds nothing.
 */
export function clusterTotalPrice(
	plan: Pick<SchemaPlan, 'priceUsd'> | undefined,
	selfHosted: boolean,
	selfHostedInstanceCount: number,
	regionPlans: readonly { regionId: string; quantity?: number }[],
	regionLookup: RegionLookup,
): number {
	if (!plan?.priceUsd) {
		return 0;
	}
	if (selfHosted) {
		return selfHostedInstanceCount * plan.priceUsd;
	}
	let total = 0;
	for (const entry of regionPlans) {
		const region = regionLookup.get(entry.regionId);
		if (region) {
			total += region.kind === 'organization'
				? plan.priceUsd * planBlocks(region, entry.quantity)
				: plan.priceUsd * region.instanceCount / 2;
		}
	}
	return total;
}

/** The plan's term in months, or `undefined` for a plan that never renews on a term (a sentinel of 1000 or more). */
export function planTermMonths(plan: Pick<SchemaPlan, 'planLimits'> | undefined): number | undefined {
	const expirationMonths = plan?.planLimits?.expirationMonths;
	return isPositive(expirationMonths) && expirationMonths < 1000 ? expirationMonths : undefined;
}

export function monthlyPrice(totalPrice: number, termMonths: number | undefined): number {
	return termMonths ? totalPrice / termMonths : totalPrice;
}
