import { ScaleSchedule, ScaleScheduleRead } from './scaleSchedule';

/** Test data in the contract's shape: a cluster growing US East from the Low tier to Lower, with custom units kept. */
export const limits = { minNoticeHours: 24, leadHours: 24, minScaleDownGapHours: 24 };

const allowed = { allowed: true, reason: null };
const refused = { allowed: false, reason: null };

export function schedule(overrides: Partial<ScaleSchedule> = {}): ScaleSchedule {
	return {
		id: 'sch-1',
		createdAt: '2027-02-01T00:00:00.000Z',
		revision: 7,
		status: 'scheduled',
		capacityNeededBy: '2027-02-16T14:00:00.000Z',
		scaleUpStartsAt: '2027-02-15T14:00:00.000Z',
		scaleDownAt: '2027-02-18T14:00:00.000Z',
		scaleUpAppliedAt: null,
		scaleDownAppliedAt: null,
		cancelledAt: null,
		regionPlans: [
			{ planId: 'plan-standard', regionId: 'us-lower' },
			{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
		],
		basePlans: [
			{ planId: 'plan-standard', regionId: 'us-low' },
			{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
		],
		regions: [
			{ regionId: 'us-low', region: 'US East', before: 2, target: 4, after: 2 },
			{ regionId: 'oreg-racks', region: 'Racks', before: 4, target: 4, after: 4 },
		],
		attention: null,
		actions: {
			edit: allowed,
			cancel: allowed,
			changeScaleDown: allowed,
			removeScaleDown: allowed,
			scheduleScaleDown: refused,
		},
		...overrides,
	};
}

export function scheduleRead(overrides: Partial<ScaleSchedule> | null = {}): ScaleScheduleRead {
	return { limits, schedule: overrides === null ? null : schedule(overrides) };
}
