import { ScaleScheduleRefusal, ScaleScheduleRefusalCode } from '@/integrations/api/cluster/scaleSchedule';
import { describe, expect, it } from 'vitest';
import { describeScheduleRefusal } from './describeScheduleRefusal';

const limits = { minNoticeHours: 36, leadHours: 24, minScaleDownGapHours: 12 };
const context = { limits, timeZone: 'America/New_York' };
const refusal = (overrides: Partial<ScaleScheduleRefusal>): ScaleScheduleRefusal => ({
	code: null,
	field: null,
	regionId: null,
	bound: null,
	message: 'The control plane says no.',
	...overrides,
});

describe('describeScheduleRefusal', () => {
	it.each<[ScaleScheduleRefusalCode, string, string]>([
		['notice-too-short', 'capacityNeededBy', 'Choose a time at least 36 hours from now.'],
		['scale-down-gap-too-short', 'scaleDownAt', 'Start scaling down at least 12 hours after the capacity is needed.'],
		['nothing-grows', 'regions', 'Increase the capacity of at least one region.'],
		[
			'region-shrinks',
			'regions',
			"A scale-up can't lower a region's capacity. Keep every region at least at its current capacity.",
		],
		[
			'schedule-exists',
			'submit',
			"This cluster already has a scaling schedule, so another one can't be added. Discard this draft to see it.",
		],
		['stale-revision', 'submit', 'This schedule changed since you opened it. Review the changes, then save again.'],
		['cluster-busy', 'submit', 'This cluster is busy with another change. Try again once it finishes.'],
		['cluster-not-schedulable', 'submit', "Scaling can't be scheduled for this cluster right now."],
		['capacity-changed', 'submit', "The cluster's capacity changed since you reviewed it. Review it, then save again."],
		[
			'scale-schedule-active',
			'submit',
			'This cluster has a scheduled scale-up. To change its size, edit or cancel the schedule.',
		],
	])('gives %s readable text beside %s', (code, control, message) => {
		expect(describeScheduleRefusal(refusal({ code }), context)).toEqual({ control, regionId: null, message, code });
	});

	it('uses the bound the refusal gives over the limits read', () => {
		expect(describeScheduleRefusal(refusal({ code: 'notice-too-short', bound: 48 }), context).message).toBe(
			'Choose a time at least 48 hours from now.',
		);
		expect(
			describeScheduleRefusal(
				refusal({ code: 'scale-down-gap-too-short', bound: '2027-02-17T14:00:00Z' }),
				context,
			).message,
		).toBe('Start scaling down at Wed, Feb 17, 2027, 9:00 AM (UTC−05:00) or later.');
	});

	it('points a region refusal at its region', () => {
		expect(describeScheduleRefusal(refusal({ code: 'region-shrinks', regionId: 'us-lower' }), context)).toMatchObject({
			control: 'regions',
			regionId: 'us-lower',
		});
	});

	it('shows the control plane’s own sentence for a code it does not know, beside the field it names', () => {
		expect(describeScheduleRefusal(refusal({ code: 'brand-new', field: 'scaleDownAt' }), context)).toEqual({
			control: 'scaleDownAt',
			regionId: null,
			message: 'The control plane says no.',
			code: 'brand-new',
		});
		expect(describeScheduleRefusal(refusal({ code: 'brand-new' }), context).control).toBe('submit');
		expect(describeScheduleRefusal(refusal({ code: null, message: null }), context).message).toBe(
			'The control plane refused this change.',
		);
	});
});
