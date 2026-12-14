import { buildRegionLookup } from '@/features/clusters/upsert/lib/regionLookup';
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { OrganizationRegion, RegionPlan } from '@/integrations/api/api.patch';

export const catalog = [
	{ id: 'us-low', region: 'US East', latencyDescription: 'Low', instanceCount: 2, purchasedBlockMultiplier: 1 },
	{ id: 'us-lower', region: 'US East', latencyDescription: 'Lower', instanceCount: 4, purchasedBlockMultiplier: 2 },
	{ id: 'us-lowest', region: 'US East', latencyDescription: 'Lowest', instanceCount: 6, purchasedBlockMultiplier: 3 },
	{ id: 'eu-low', region: 'EU West', latencyDescription: 'Low', instanceCount: 2, purchasedBlockMultiplier: 1 },
] as SchemaRegion[];

export const organizationRegions = [
	{ id: 'oreg-racks', organizationId: 'org-1', name: 'Racks', placement: { gcp: ['dc-1', 'dc-2'] } },
] as OrganizationRegion[];

export const lookup = buildRegionLookup(catalog, organizationRegions, undefined);

export const planTypes = [
	{ id: 'plan-standard', priceUsd: 100, planLimits: { expirationMonths: 1 } },
] as unknown as SchemaPlan[];

export const clusterPlans: RegionPlan[] = [
	{ planId: 'plan-standard', regionId: 'us-low' },
	{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
];

export { limits, schedule, scheduleRead } from '@/integrations/api/cluster/scaleScheduleTestHelpers';
