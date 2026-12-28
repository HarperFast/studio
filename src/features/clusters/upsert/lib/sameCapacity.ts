import { isOrganizationRegionId } from './regionLookup';

interface CapacityPlan {
	planId?: string | null;
	regionId?: string | null;
	quantity?: number | null;
}

function capacityKey({ planId, regionId, quantity }: CapacityPlan): string {
	return `${planId ?? ''}\u0000${regionId ?? ''}\u0000${isOrganizationRegionId(regionId) ? quantity ?? 1 : ''}`;
}

/**
 * Whether two sets of region plans give a cluster the same size: the same plan in the same regions, and an
 * organization region the same units, 1 when a plan leaves them out as central manager does. Order and any other field
 * a stored plan carries are not size.
 */
export function sameCapacity(a: readonly CapacityPlan[], b: readonly CapacityPlan[]): boolean {
	const left = a.map(capacityKey).sort();
	const right = b.map(capacityKey).sort();
	return left.length === right.length && left.every((key, index) => key === right[index]);
}
