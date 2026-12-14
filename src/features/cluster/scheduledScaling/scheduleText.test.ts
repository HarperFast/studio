import { describe, expect, it } from 'vitest';
import { billingRule, statusHeader } from './scheduleText';

describe('statusHeader', () => {
	it('names a status it does not know as the control plane does, whatever the string', () => {
		expect(statusHeader('paused')).toBe('paused');
		expect(statusHeader('__proto__')).toBe('__proto__');
		expect(statusHeader('toString')).toBe('toString');
		expect(statusHeader('failed')).toBe('Needs attention');
	});
});

describe('billingRule', () => {
	it('leaves out the sentence about rates where none are shown', () => {
		expect(billingRule(true)).toBe(
			"When scaling up begins, you'll pay full price for the added capacity for a full billing period, and your "
				+ 'billing cycle will restart. Scaling down gives no credit for the current billing period. The monthly rates '
				+ 'above describe the capacity shown. Your invoice will show the exact charge.',
		);
		expect(billingRule(false)).not.toContain('monthly rates');
		expect(billingRule(false)).toContain('Your invoice will show the exact charge.');
	});
});
