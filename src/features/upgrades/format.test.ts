import {
	describeCycleStatus,
	describeSkipReason,
	describeSlot,
	describeSource,
	describeUpgradeStatus,
	describeVersions,
	describeWhen,
	formatMonth,
	fromUtcInputValue,
	toUtcInputValue,
} from '@/features/upgrades/format';
import { formatUtc, formatUtcCompact } from '@/lib/utcTime';
import { describe, expect, it } from 'vitest';

const times = {
	scheduledAt: '2026-12-08T15:00:00.000Z',
	startedAt: '2026-12-08T15:02:00.000Z',
	finishedAt: '2026-12-08T15:40:00.000Z',
};

describe('upgrade formatting', () => {
	it('shows and reads dates in UTC, whatever the browser zone', () => {
		expect(formatUtc('2026-12-08T15:00:00.000Z')).toBe('Tue, Dec 8, 2026, 15:00 UTC');
		expect(formatUtcCompact('2026-12-08T15:00:00.000Z')).toBe('Dec 8, 2026, 15:00');
		expect(toUtcInputValue('2026-12-08T15:00:00.000Z')).toBe('2026-12-08T15:00');
		expect(fromUtcInputValue('2026-12-08T15:00')).toBe('2026-12-08T15:00:00.000Z');
		expect(fromUtcInputValue('2026-12-08T15:00:30')).toBe('2026-12-08T15:00:30.000Z');
	});

	it('reads nothing from an unreadable date', () => {
		expect(formatUtc(null)).toBe('—');
		expect(formatUtc('soon')).toBe('—');
		expect(toUtcInputValue('soon')).toBe('');
		expect(fromUtcInputValue('')).toBeNull();
		expect(fromUtcInputValue('2026-13-45T99:00')).toBeNull();
	});

	it('describes the slot and a month', () => {
		expect(describeSlot({ week: 4, weekday: 1, startHourUtc: 9, offHours: false })).toBe(
			'the fourth Monday of each month, 09:00 UTC',
		);
		expect(formatMonth('2027-01')).toBe('January 2027');
	});

	it('draws the version arrow only for an upgrade that finished', () => {
		expect(describeVersions({ status: 'done', fromVersion: '5.6.1', toVersion: '5.6.2' })).toEqual({
			main: '5.6.1 → 5.6.2',
			detail: null,
		});
		expect(describeVersions({ status: 'skipped', fromVersion: '5.6.1', toVersion: '5.6.2' })).toEqual({
			main: 'Target 5.6.2',
			detail: 'Stayed on 5.6.1',
		});
		expect(describeVersions({ status: 'failed', fromVersion: '5.6.1', toVersion: '5.6.2' })).toEqual({
			main: 'Target 5.6.2',
			detail: 'Was on 5.6.1',
		});
		expect(describeVersions({ status: 'planned', fromVersion: '5.6.1', toVersion: null })).toEqual({
			main: 'Target not chosen yet',
			detail: 'Installed 5.6.1',
		});
	});

	it('says whether a time is when the upgrade was meant to run or when it did', () => {
		expect(describeWhen({ status: 'done', ...times })).toEqual({ label: 'Finished', at: times.finishedAt });
		expect(describeWhen({ status: 'running', ...times, finishedAt: null })).toEqual({
			label: 'Started',
			at: times.startedAt,
		});
		expect(describeWhen({ status: 'missed', ...times, startedAt: null, finishedAt: null })).toEqual({
			label: 'Was scheduled',
			at: times.scheduledAt,
		});
		expect(describeWhen({ status: 'planned', ...times, startedAt: null, finishedAt: null })).toEqual({
			label: 'Scheduled',
			at: times.scheduledAt,
		});
	});

	it('never shows a stored status, source or skip reason as it is', () => {
		expect(describeUpgradeStatus('rolled-back')).toBe('Status unknown');
		expect(describeCycleStatus('paused')).toBe('Status unknown');
		expect(describeSource('workflow-retry')).toBe('Other upgrade');
		expect(
			describeSkipReason('Its notice time passed while automatic upgrades were off or Central Manager was down.'),
		).toBe("Its notice time passed while Harper's automatic upgrades were not running.");
		expect(describeSkipReason('An upgrade exception (exc-42) leaves the organization out.')).toBe(
			'Harper staff set your organization to be left out of automatic upgrades.',
		);
		// A newer central manager words it for customers itself.
		expect(describeSkipReason('A period without automatic upgrades covers the rest of the month.')).toBe(
			'A period without automatic upgrades covers the rest of the month.',
		);
	});
});
