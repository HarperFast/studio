import { SchemaRegion } from '@/integrations/api/api.gen';
import { OrganizationRegion } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import { clusterTotalPrice, monthlyPrice, planTermMonths } from './clusterPrice';
import { buildRegionLookup } from './regionLookup';

const catalog = [
	{ id: 'us-low', region: 'US East', latencyDescription: 'Low', instanceCount: 2, purchasedBlockMultiplier: 1 },
	{ id: 'us-lower', region: 'US East', latencyDescription: 'Lower', instanceCount: 4, purchasedBlockMultiplier: 2 },
] as SchemaRegion[];
const organizationRegions = [
	{ id: 'oreg-a', organizationId: 'org-1', name: 'Racks', placement: { gcp: ['us-1', 'us-2', 'us-3'] } },
] as OrganizationRegion[];
const lookup = buildRegionLookup(catalog, organizationRegions, undefined);
const plan = { priceUsd: 100 };

describe('clusterTotalPrice', () => {
	it('prices a catalog tier by its instance pairs', () => {
		expect(clusterTotalPrice(plan, false, 0, [{ regionId: 'us-low' }], lookup)).toBe(100);
		expect(clusterTotalPrice(plan, false, 0, [{ regionId: 'us-lower' }], lookup)).toBe(200);
	});

	it('prices an organization region by the blocks its units buy, rounded once', () => {
		// Three datacenters per unit: 2 units = 6 instances = 3 blocks.
		expect(clusterTotalPrice(plan, false, 0, [{ regionId: 'oreg-a', quantity: 2 }], lookup)).toBe(300);
		// 1 unit = 3 instances = 2 blocks, not 1.5.
		expect(clusterTotalPrice(plan, false, 0, [{ regionId: 'oreg-a' }], lookup)).toBe(200);
	});

	it('sums every region and skips one the lookup cannot resolve', () => {
		expect(
			clusterTotalPrice(plan, false, 0, [{ regionId: 'us-low' }, { regionId: 'oreg-a' }, { regionId: 'gone' }], lookup),
		).toBe(300);
	});

	it('prices a self-hosted cluster by its instances', () => {
		expect(clusterTotalPrice(plan, true, 3, [{ regionId: 'us-low' }], lookup)).toBe(300);
	});

	it('is free without a priced plan', () => {
		expect(clusterTotalPrice(undefined, false, 0, [{ regionId: 'us-low' }], lookup)).toBe(0);
		expect(clusterTotalPrice({ priceUsd: 0 }, false, 0, [{ regionId: 'us-low' }], lookup)).toBe(0);
	});
});

describe('planTermMonths and monthlyPrice', () => {
	it('divides a term price into months', () => {
		const term = planTermMonths({ planLimits: { expirationMonths: 12 } as never });
		expect(term).toBe(12);
		expect(monthlyPrice(1200, term)).toBe(100);
	});

	it('leaves a plan with no real term as a total', () => {
		expect(planTermMonths({ planLimits: { expirationMonths: 1000 } as never })).toBeUndefined();
		expect(planTermMonths({ planLimits: { expirationMonths: 0 } as never })).toBeUndefined();
		expect(planTermMonths(undefined)).toBeUndefined();
		expect(monthlyPrice(300, undefined)).toBe(300);
	});
});
