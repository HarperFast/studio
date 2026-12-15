import { describe, expect, it } from 'vitest';
import { describeOfferPlans, offerEndLabel, offerRegionPlans } from './grantOffer';

const offer = {
	id: 'cgr-offer',
	shape: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }],
	endsAt: null,
};
const plans = [{ planId: 'fabric-block-trial', regionId: 'us-1', region: 'US East' }];

describe('accepting a comp offer', () => {
	it("asks the offer's plan in each region the cluster runs, keeping its quantity", () => {
		expect(offerRegionPlans(offer, plans)).toEqual([{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }]);
		expect(
			offerRegionPlans(
				{ ...offer, shape: [{ planId: 'p', regionId: 'oreg-1', quantity: 3 }] },
				[{ planId: 'q', regionId: 'oreg-1', region: 'Mine', quantity: 3 }],
			),
		).toEqual([{ planId: 'p', regionId: 'oreg-1', quantity: 3 }]);
		expect(offerRegionPlans(offer, [{ ...plans[0], quantity: 1 }])).toEqual([
			{ planId: 'fabric-block-hobbyist', regionId: 'us-1' },
		]);
		expect(
			offerRegionPlans({ ...offer, shape: [{ planId: 'p', regionId: 'oreg-1' }] }, [
				{ planId: 'q', regionId: 'oreg-1', region: 'Mine' },
			]),
		).toEqual([{ planId: 'p', regionId: 'oreg-1', quantity: 1 }]);
	});

	it('is null when the offer no longer fits the regions the cluster runs', () => {
		expect(offerRegionPlans(offer, [])).toBeNull();
		expect(offerRegionPlans(offer, [{ ...plans[0], regionId: 'us-2' }])).toBeNull();
		expect(offerRegionPlans(offer, [...plans, { planId: 'x', regionId: 'us-2', region: 'US West' }])).toBeNull();
		expect(offerRegionPlans({ ...offer, shape: [{ planId: 'p', regionId: 'us-1', quantity: 2 }] }, plans)).toBeNull();
	});

	it('names plans and regions, and the end', () => {
		expect(describeOfferPlans(offer, plans, (id) => id.toUpperCase())).toBe('FABRIC-BLOCK-HOBBYIST in US East');
		expect(offerEndLabel(null)).toBe('with no end date');
		expect(offerEndLabel('2027-06-01T12:00:00.000Z')).toMatch(/^until .*2027/);
	});
});
