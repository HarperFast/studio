import { describe, expect, it } from 'vitest';
import { billingRule, SCHEDULED_SCALING_BILLING, statusHeader } from './scheduleText';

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
		expect(billingRule(true)).toBe(SCHEDULED_SCALING_BILLING.rule);
		expect(billingRule(false)).not.toContain('monthly rates');
		expect(billingRule(false)).toContain('Your invoice will show the exact charge.');
	});
});
