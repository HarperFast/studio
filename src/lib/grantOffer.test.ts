import { describe, expect, it } from 'vitest';
import { describeOfferPlans, offerAsGrant, offerEndLabel } from './grantOffer';

const offer = {
	id: 'cgr-offer',
	shape: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }],
	endsAt: null,
};
const plans = [{ planId: 'fabric-block-trial', regionId: 'us-1', region: 'US East' }];

describe('a pending comp', () => {
	it('is listed as a comp with its shape and end, and no allow-lists', () => {
		expect(offerAsGrant(offer)).toEqual({
			id: 'cgr-offer',
			source: 'comped',
			endsAt: null,
			shape: offer.shape,
			allowedPlanIds: null,
			allowedRegionIds: null,
		});
	});

	it('names plans and regions, and the end', () => {
		expect(describeOfferPlans(offer, plans, (id) => id.toUpperCase())).toBe('FABRIC-BLOCK-HOBBYIST in US East');
		expect(offerEndLabel(null)).toBe('with no end date');
		expect(offerEndLabel('2027-06-01T12:00:00.000Z')).toMatch(/^until .*2027/);
	});
});
