import { describe, expect, it } from 'vitest';
import { sameCapacity } from './sameCapacity';

describe('sameCapacity', () => {
	it('matches the plans a save would send to the stored ones, whatever their order and extra fields', () => {
		expect(sameCapacity(
			[{ planId: 'p', regionId: 'oreg-racks', quantity: 2 }, { planId: 'p', regionId: 'us-low' }],
			[{ planId: 'p', regionId: 'us-low', quantity: undefined }, { planId: 'p', regionId: 'oreg-racks', quantity: 2 }],
		)).toBe(true);
	});

	it('counts an organization region with no units as one unit', () => {
		expect(
			sameCapacity([{ planId: 'p', regionId: 'oreg-racks', quantity: 1 }], [{ planId: 'p', regionId: 'oreg-racks' }]),
		)
			.toBe(true);
	});

	it.each([
		['another tier', [{ planId: 'p', regionId: 'us-lower' }]],
		['another plan', [{ planId: 'q', regionId: 'us-low' }]],
		['another region added', [{ planId: 'p', regionId: 'us-low' }, { planId: 'p', regionId: 'eu-low' }]],
		['no regions', []],
	])('tells %s apart', (_label, plans) => {
		expect(sameCapacity(plans, [{ planId: 'p', regionId: 'us-low' }])).toBe(false);
	});

	it('tells other units of an organization region apart', () => {
		expect(
			sameCapacity([{ planId: 'p', regionId: 'oreg-racks', quantity: 3 }], [{ planId: 'p', regionId: 'oreg-racks' }]),
		)
			.toBe(false);
	});
});
