import type { ClusterGrant, ClusterGrantOffer, RegionPlan } from '@/integrations/api/api.patch';

const sameRegion = (a: string | null | undefined, b: string | null | undefined) => (a || null) === (b || null);

/** What the Available grants picker and its prefill read from a grant. */
export type PickableGrant = Pick<
	ClusterGrant,
	'id' | 'source' | 'endsAt' | 'shape' | 'allowedPlanIds' | 'allowedRegionIds'
>;

/**
 * A pending comp, as the Scaling page's Available grants picker lists it: picking it fills and locks the form with its
 * shape, and the update sends its id, which central-manager admits only with exactly that shape.
 */
export function offerAsGrant(offer: ClusterGrantOffer): PickableGrant {
	return {
		id: offer.id,
		source: 'comped',
		endsAt: offer.endsAt,
		shape: offer.shape,
		allowedPlanIds: null,
		allowedRegionIds: null,
	};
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
