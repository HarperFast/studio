import { ScaleSchedule, ScaleScheduleRead } from '@/integrations/api/cluster/scaleSchedule';
import { describe, expect, it } from 'vitest';
import { FAST_REFRESH_MS, NEAR_PLANNED_TIME_MS, scheduleRefreshInterval, SLOW_REFRESH_MS } from './refreshPolicy';

const NOW = Date.parse('2027-02-10T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (offset: number) => new Date(NOW + offset).toISOString();

function read(overrides: Partial<ScaleSchedule> = {}): ScaleScheduleRead {
	return {
		limits: { minNoticeHours: 24, leadHours: 24, minScaleDownGapHours: 24 },
		schedule: {
			status: 'scheduled',
			scaleUpStartsAt: at(48 * HOUR),
			capacityNeededBy: at(72 * HOUR),
			scaleDownAt: at(120 * HOUR),
			...overrides,
		} as ScaleSchedule,
	};
}

describe('scheduleRefreshInterval', () => {
	it('reads nothing on a timer without a schedule or once it is over', () => {
		expect(scheduleRefreshInterval(undefined, NOW)).toBe(false);
		expect(scheduleRefreshInterval({ ...read(), schedule: null }, NOW)).toBe(false);
		expect(scheduleRefreshInterval(read({ status: 'done' }), NOW)).toBe(false);
		expect(scheduleRefreshInterval(read({ status: 'cancelled' }), NOW)).toBe(false);
	});

	it('reads slowly while a schedule waits', () => {
		expect(scheduleRefreshInterval(read(), NOW)).toBe(SLOW_REFRESH_MS);
		expect(scheduleRefreshInterval(read({ status: 'failed' }), NOW)).toBe(SLOW_REFRESH_MS);
	});

	it.each(['scale-up-due', 'scaling-up', 'scale-down-due', 'scaling-down'])('reads fast while %s', (status) => {
		expect(scheduleRefreshInterval(read({ status }), NOW)).toBe(FAST_REFRESH_MS);
	});

	it('reads fast near a planned time, on either side of it', () => {
		expect(scheduleRefreshInterval(read({ scaleUpStartsAt: at(10 * MINUTE) }), NOW)).toBe(FAST_REFRESH_MS);
		expect(scheduleRefreshInterval(read({ status: 'scaled-up', scaleDownAt: at(-5 * MINUTE) }), NOW)).toBe(
			FAST_REFRESH_MS,
		);
	});

	it('never sleeps past the start of a planned time’s window', () => {
		expect(scheduleRefreshInterval(read({ scaleUpStartsAt: at(NEAR_PLANNED_TIME_MS + 2 * MINUTE) }), NOW)).toBe(
			2 * MINUTE,
		);
		expect(scheduleRefreshInterval(read({ scaleUpStartsAt: at(NEAR_PLANNED_TIME_MS + 1_000) }), NOW)).toBe(
			FAST_REFRESH_MS,
		);
	});
});
