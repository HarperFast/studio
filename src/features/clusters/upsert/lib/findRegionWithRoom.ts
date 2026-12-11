import { SchemaRegion } from '@/integrations/api/api.gen';

// Global spans the most locations, so it is the likeliest to have room when the region in hand has none.
const FALLBACK_REGION_NAMES = ['Global', 'US'];

/** A region with room: another latency of `currentRegionName` first, then Global, then US, then any. */
export function findRegionWithRoom(
	candidates: readonly SchemaRegion[],
	currentRegionName: string | undefined,
	hasRoom: (region: SchemaRegion) => boolean,
): SchemaRegion | undefined {
	for (const regionName of [currentRegionName, ...FALLBACK_REGION_NAMES]) {
		const match = regionName && candidates.find(region => region.region === regionName && hasRoom(region));
		if (match) {
			return match;
		}
	}
	return candidates.find(hasRoom);
}
