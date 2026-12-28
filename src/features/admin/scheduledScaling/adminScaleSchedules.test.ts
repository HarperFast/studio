import { AdminScaleSchedule } from '@/integrations/api/cluster/scaleSchedule';
import { schedule } from '@/integrations/api/cluster/scaleScheduleTestHelpers';
import { describe, expect, it } from 'vitest';
import { byPlannedStart, forecastKind, needsAttention, willAddHosts } from './adminScaleSchedules';

function row(overrides: Partial<AdminScaleSchedule> = {}, forecast: Partial<AdminScaleSchedule['forecast']> = {}) {
	return {
		organizationId: 'org-1',
		organizationName: 'Shop',
		clusterId: 'clu-1',
		clusterName: 'prod',
		schedule: schedule(),
		lastFailure: null,
		...overrides,
		forecast: { outcome: 'fits', checkedAt: null, stale: false, hostsByRegion: [], problem: null, ...forecast },
	} as AdminScaleSchedule;
}

describe('forecastKind', () => {
	it('tells hosts to add apart from no forecast to trust', () => {
		expect(forecastKind(row({}, { outcome: 'adds-hosts' }))).toBe('adds-hosts');
		expect(forecastKind(row({}, { outcome: 'unknown' }))).toBe('unknown-or-stale');
		expect(forecastKind(row({}, { outcome: 'adds-hosts', stale: true }))).toBe('unknown-or-stale');
		expect(forecastKind(row({}, { outcome: 'fits', stale: true }))).toBe('unknown-or-stale');
		expect(forecastKind(row({}, { outcome: 'something-new' }))).toBe('unknown-or-stale');
		expect(forecastKind(row())).toBeNull();
	});

	it('stops forecasting once the scale-up has started', () => {
		expect(forecastKind(row({ schedule: schedule({ status: 'scaling-up' }) }, { outcome: 'unknown' }))).toBeNull();
	});
});

describe('needsAttention and willAddHosts', () => {
	it('holds a failure, no forecast to trust, or a re-plan, until the schedule is over', () => {
		expect(needsAttention(row({ schedule: schedule({ status: 'failed' }) }))).toBe(true);
		expect(
			needsAttention(row({ schedule: schedule({ attention: { kind: 'failed', phase: 'scale-up', message: '' } }) })),
		).toBe(true);
		expect(needsAttention(row({}, { outcome: 'unknown' }))).toBe(true);
		expect(
			needsAttention(row({ schedule: schedule({ attention: { kind: 'needs-replan', phase: null, message: '' } }) })),
		).toBe(true);
		expect(needsAttention(row())).toBe(false);
		expect(needsAttention(row({ schedule: schedule({ status: 'cancelled' }) }, { outcome: 'unknown' }))).toBe(false);
	});

	it('keeps adding hosts out of the problems', () => {
		const adding = row({}, { outcome: 'adds-hosts' });
		expect(needsAttention(adding)).toBe(false);
		expect(willAddHosts(adding)).toBe(true);
		expect(willAddHosts(row())).toBe(false);
	});

	it('holds a forecast problem as needing attention, never as hosts to add and nothing more', () => {
		const problem = 'No allowed host type in US East.';
		const blocked = row({}, { outcome: 'adds-hosts', problem });
		expect(forecastKind(blocked)).toBe('problem');
		expect(forecastKind(row({}, { outcome: 'fits', problem }))).toBe('problem');
		expect(needsAttention(blocked)).toBe(true);
		expect(willAddHosts(blocked)).toBe(false);
		expect(needsAttention(row({ schedule: schedule({ status: 'scaling-up' }) }, { problem }))).toBe(false);
		expect(forecastKind(row({}, { outcome: 'fits', stale: true, problem }))).toBe('problem');
	});
});

it('orders by the earliest scale-up start', () => {
	const later = row({ schedule: schedule({ scaleUpStartsAt: '2027-03-01T00:00:00Z' }) });
	const sooner = row({ schedule: schedule({ scaleUpStartsAt: '2027-02-01T00:00:00Z' }) });
	expect([later, sooner].sort(byPlannedStart)).toEqual([sooner, later]);
});
