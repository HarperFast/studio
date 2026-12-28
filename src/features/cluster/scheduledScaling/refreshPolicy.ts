import { ScaleScheduleRead } from '@/integrations/api/cluster/scaleSchedule';
import { isScheduleOver } from './scheduleText';

export const FAST_REFRESH_MS = 15_000;
export const SLOW_REFRESH_MS = 5 * 60_000;
/** How close to a planned time the page reads the schedule at the fast pace. */
export const NEAR_PLANNED_TIME_MS = 15 * 60_000;

const RUNNING_STATUSES: ReadonlySet<string> = new Set(['scale-up-due', 'scaling-up', 'scale-down-due', 'scaling-down']);

/**
 * How often the schedule page reads the schedule again: not at all once it is over (or there is none), fast while a
 * phase runs or near a planned time, slowly otherwise — but never sleeping past the start of a planned time's window.
 * Focus and writes read it too; see `scheduleQueryOptions`.
 */
export function scheduleRefreshInterval(read: ScaleScheduleRead | undefined, now: number): number | false {
	const schedule = read?.schedule;
	if (!schedule || isScheduleOver(schedule.status)) {
		return false;
	}
	if (RUNNING_STATUSES.has(schedule.status)) {
		return FAST_REFRESH_MS;
	}
	let interval = SLOW_REFRESH_MS;
	for (const planned of [schedule.scaleUpStartsAt, schedule.capacityNeededBy, schedule.scaleDownAt]) {
		const at = planned ? Date.parse(planned) : Number.NaN;
		if (!Number.isFinite(at)) { continue; }
		const untilWindow = at - NEAR_PLANNED_TIME_MS - now;
		if (untilWindow <= 0 && now - at <= NEAR_PLANNED_TIME_MS) {
			return FAST_REFRESH_MS;
		}
		if (untilWindow > 0) {
			interval = Math.min(interval, Math.max(untilWindow, FAST_REFRESH_MS));
		}
	}
	return interval;
}
