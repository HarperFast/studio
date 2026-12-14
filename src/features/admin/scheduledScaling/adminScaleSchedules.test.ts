import { AdminScaleSchedule } from '@/integrations/api/cluster/scaleSchedule';
import { schedule } from '@/integrations/api/cluster/scaleScheduleTestHelpers';
import { describe, expect, it } from 'vitest';
import { byPlannedStart, fitKind, needsAttention } from './adminScaleSchedules';

function row(overrides: Partial<AdminScaleSchedule> = {}, fit: Partial<AdminScaleSchedule['fit']> = {}) {
	return {
		organizationId: 'org-1',
		organizationName: 'Shop',
		clusterId: 'clu-1',
		clusterName: 'prod',
		schedule: schedule(),
		lastFailure: null,
		...overrides,
		fit: { status: 'fits', checkedAt: null, stale: false, regionId: null, region: null, reliesOn: [], ...fit },
	} as AdminScaleSchedule;
}

describe('fitKind', () => {
	it('tells the three kinds apart', () => {
		expect(fitKind(row({}, { status: 'insufficient' }))).toBe('insufficient');
		expect(fitKind(row({}, { status: 'needs-scale-down' }))).toBe('needs-scale-down');
		expect(fitKind(row({}, { status: 'unknown' }))).toBe('unknown-or-stale');
		expect(fitKind(row({}, { status: 'fits', stale: true }))).toBe('unknown-or-stale');
		expect(fitKind(row({}, { status: 'something-new' }))).toBe('unknown-or-stale');
		expect(fitKind(row())).toBeNull();
	});

	it('stops asking about fit once the scale-up has started', () => {
		expect(fitKind(row({ schedule: schedule({ status: 'scaling-up' }) }, { status: 'insufficient' }))).toBeNull();
	});
});

describe('needsAttention', () => {
	it('holds a fit problem, a reported problem or a failure, until the schedule is over', () => {
		expect(needsAttention(row({}, { status: 'insufficient' }))).toBe(true);
		expect(
			needsAttention(row({ schedule: schedule({ attention: { kind: 'needs-replan', phase: null, message: '' } }) })),
		).toBe(true);
		expect(needsAttention(row({ schedule: schedule({ status: 'failed' }) }))).toBe(true);
		expect(needsAttention(row())).toBe(false);
		expect(needsAttention(row({ schedule: schedule({ status: 'cancelled' }) }, { status: 'insufficient' }))).toBe(
			false,
		);
	});
});

it('orders by the earliest scale-up start', () => {
	const later = row({ schedule: schedule({ scaleUpStartsAt: '2027-03-01T00:00:00Z' }) });
	const sooner = row({ schedule: schedule({ scaleUpStartsAt: '2027-02-01T00:00:00Z' }) });
	expect([later, sooner].sort(byPlannedStart)).toEqual([sooner, later]);
});
