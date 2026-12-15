import type { ClusterGrantOffer, ClusterUpsertRegionPlan, RegionPlan } from '@/integrations/api/api.patch';

const sameRegion = (a: string | null | undefined, b: string | null | undefined) => (a || null) === (b || null);

/**
 * The plan change that accepts `offer`: each region the cluster runs keeps its id and quantity and takes the offer's
 * plan. Null when the offer no longer fits the cluster's regions, which central-manager would refuse.
 */
export function offerRegionPlans(
	offer: ClusterGrantOffer,
	plans: RegionPlan[] | undefined,
): ClusterUpsertRegionPlan[] | null {
	const regions = plans ?? [];
	if (regions.length === 0 || regions.length !== offer.shape.length) { return null; }
	const regionPlans: ClusterUpsertRegionPlan[] = [];
	for (const plan of regions) {
		const entry = offer.shape.find((candidate) => sameRegion(candidate.regionId, plan.regionId));
		if (!entry || (entry.quantity ?? 1) !== (plan.quantity ?? 1) || !plan.regionId) { return null; }
		// As central-manager stores a shape: a quantity only where it is above one, which only an org region has.
		regionPlans.push({
			planId: entry.planId,
			regionId: plan.regionId,
			...((plan.quantity ?? 1) > 1 ? { quantity: plan.quantity } : {}),
		});
	}
	return regionPlans;
}

export function describeOfferPlans(
	offer: ClusterGrantOffer,
	plans: RegionPlan[] | undefined,
	planName: (planId: string) => string = (planId) => planId,
): string {
	return offer.shape
		.map((entry) => {
			const region = (plans ?? []).find((plan) => sameRegion(plan.regionId, entry.regionId));
			const where = region?.region ?? entry.regionId;
			return where ? `${planName(entry.planId)} in ${where}` : planName(entry.planId);
		})
		.join(', ');
}

export function offerEndLabel(endsAt: string | null): string {
	return endsAt
		? `until ${new Date(endsAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`
		: 'with no end date';
}
