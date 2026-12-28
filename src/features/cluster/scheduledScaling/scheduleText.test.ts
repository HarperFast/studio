import { describe, expect, it } from 'vitest';
import {
	billingRule,
	cancelEffectText,
	capacityLateText,
	KEEP_CAPACITY_TEXT,
	removeScaleDownText,
	sizeLockOf,
	statusHeader,
} from './scheduleText';
import { schedule } from './testFixtures';

const allowed = { allowed: true, reason: null };
const refused = { allowed: false, reason: null };
const nothingAllowed = {
	edit: refused,
	cancel: refused,
	changeScaleDown: refused,
	removeScaleDown: refused,
	scheduleScaleDown: refused,
};

describe('sizeLockOf', () => {
	it('holds the size for the schedule to change while it can still be edited or cancelled', () => {
		expect(sizeLockOf(schedule())).toBe('scale-up');
		expect(sizeLockOf(schedule({ status: 'scale-up-due', actions: { ...nothingAllowed, cancel: allowed } }))).toBe(
			'scale-up',
		);
	});

	it('holds it for the scale-down once only that can change, whatever the status says', () => {
		expect(
			sizeLockOf(schedule({ status: 'scaled-up', actions: { ...nothingAllowed, removeScaleDown: allowed } })),
		).toBe('scale-down');
	});

	it('holds it while a phase runs, and for any other unfinished schedule with nothing left to change', () => {
		expect(sizeLockOf(schedule({ status: 'scaling-up', actions: nothingAllowed }))).toBe('running');
		expect(sizeLockOf(schedule({ status: 'scale-down-due', actions: nothingAllowed }))).toBe('running');
		expect(sizeLockOf(schedule({ status: 'failed', actions: nothingAllowed }))).toBe('held');
	});

	it('holds nothing once the schedule is over', () => {
		expect(sizeLockOf(schedule({ status: 'done' }))).toBeNull();
		expect(sizeLockOf(schedule({ status: 'cancelled' }))).toBeNull();
	});
});

describe('removeScaleDownText', () => {
	it('says the capacity stays before the scale-up, and that the schedule ends after it', () => {
		expect(removeScaleDownText({ scaleUpAppliedAt: null })).toBe(KEEP_CAPACITY_TEXT);
		expect(removeScaleDownText({ scaleUpAppliedAt: '2027-02-15T14:20:00.000Z' })).toBe(
			'The cluster keeps its current size, and the schedule ends.',
		);
	});
});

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

describe('cancelEffectText', () => {
	it('says nothing has changed while the scale-up is not applied, whatever the status says', () => {
		expect(cancelEffectText({ scaleUpAppliedAt: null, scaleDownAt: '2027-02-18T14:00:00.000Z' })).toBe(
			'Nothing has changed yet. The cluster stays at its current capacity.',
		);
		expect(cancelEffectText({ scaleUpAppliedAt: null, scaleDownAt: null })).toBe(
			'Nothing has changed yet. The cluster stays at its current capacity.',
		);
	});

	it("says the added capacity stays once applied, and that the scale-down won't run only when there is one", () => {
		expect(cancelEffectText({ scaleUpAppliedAt: '2027-02-15T14:20:00.000Z', scaleDownAt: '2027-02-18T14:00:00.000Z' }))
			.toBe(
				"The added capacity stays in place. The scheduled scale-down won't run, so scale down from the Scaling page "
					+ 'when you no longer need it.',
			);
		expect(cancelEffectText({ scaleUpAppliedAt: '2027-02-15T14:20:00.000Z', scaleDownAt: null })).toBe(
			'The added capacity stays in place. Scale down from the Scaling page when you no longer need it.',
		);
	});
});

describe('capacityLateText', () => {
	const neededBy = 'Tue, Feb 16, 2027, 9:00 AM (UTC−05:00)';

	it('names the capacity time, then says the scale-up has not started', () => {
		const text = "The added capacity wasn't in place by Tue, Feb 16, 2027, 9:00 AM (UTC−05:00). "
			+ "The scale-up hasn't started yet.";
		expect(capacityLateText(neededBy, 'scale-up-due')).toBe(text);
		expect(capacityLateText(neededBy, 'scheduled')).toBe(text);
	});

	it('says the scale-up is still running while it runs', () => {
		expect(capacityLateText(neededBy, 'scaling-up')).toBe(
			"The added capacity wasn't in place by Tue, Feb 16, 2027, 9:00 AM (UTC−05:00). The scale-up is still running.",
		);
	});
});
