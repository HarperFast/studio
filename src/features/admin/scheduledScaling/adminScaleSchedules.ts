import { scheduledScalingEnabled } from '@/config/constants';
import { isScaleUpPending, isScheduleOver } from '@/features/cluster/scheduledScaling/scheduleText';
import { AdminScaleSchedule, listAdminScaleSchedules } from '@/integrations/api/cluster/scaleSchedule';
import { errorStatus } from '@/lib/errorStatus';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { queryOptions } from '@tanstack/react-query';

export type FitKind = 'insufficient' | 'needs-scale-down' | 'unknown-or-stale';

export const FIT_KIND_LABELS: Record<FitKind, string> = {
	'insufficient': 'Insufficient capacity',
	'needs-scale-down': 'Fits only if another cluster scales down',
	'unknown-or-stale': 'Fit unknown or stale',
};

/**
 * Which of the three fit problems a schedule has, as the control plane reports it, or `null` when its increase fits
 * (or no longer has to: the scale-up has started, finished or been called off).
 */
export function fitKind(row: AdminScaleSchedule): FitKind | null {
	if (!isScaleUpPending(row.schedule.status)) { return null; }
	if (row.fit.status === 'insufficient') { return 'insufficient'; }
	if (row.fit.status === 'needs-scale-down') { return 'needs-scale-down'; }
	return row.fit.status === 'fits' && !row.fit.stale ? null : 'unknown-or-stale';
}

/** A schedule still running its course that has a fit problem, a problem the control plane flags, or a failure. */
export function needsAttention(row: AdminScaleSchedule): boolean {
	if (isScheduleOver(row.schedule.status)) { return false; }
	return fitKind(row) !== null || row.schedule.attention !== null || row.schedule.status === 'failed';
}

/** Earliest scale-up start first. */
export function byPlannedStart(a: AdminScaleSchedule, b: AdminScaleSchedule): number {
	return Date.parse(a.schedule.scaleUpStartsAt) - Date.parse(b.schedule.scaleUpStartsAt);
}

const LIST_REFRESH_MS = 60_000;

export function adminScaleSchedulesQueryOptions() {
	return queryOptions({
		queryKey: ['adminScaleSchedules'],
		queryFn: listAdminScaleSchedules,
		enabled: scheduledScalingEnabled,
		retry: (failureCount, error) => failureCount < 1 && ![403, 404].includes(errorStatus(error) ?? 0),
		refetchInterval: pollUnlessForbidden(LIST_REFRESH_MS),
		meta: { reportsOwnFailure: true },
	});
}
