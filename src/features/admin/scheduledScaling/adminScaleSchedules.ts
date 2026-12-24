import { scheduledScalingEnabled } from '@/config/constants';
import { isScaleUpPending, isScheduleOver } from '@/features/cluster/scheduledScaling/scheduleText';
import { AdminScaleSchedule, listAdminScaleSchedules } from '@/integrations/api/cluster/scaleSchedule';
import { errorStatus } from '@/lib/errorStatus';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { queryOptions } from '@tanstack/react-query';

type ForecastKind = 'problem' | 'adds-hosts' | 'unknown-or-stale';

export const FORECAST_KIND_LABELS: Record<Exclude<ForecastKind, 'problem'>, string> = {
	'adds-hosts': 'Will add hosts',
	'unknown-or-stale': 'Forecast unknown or stale',
};

/**
 * What the control plane forecasts for a scale-up that hasn't started: a problem that will make it fail at its start
 * (ahead of everything else), hosts it will add, or no forecast to trust. `null` when it fits on the hosts there are,
 * or once the scale-up has started, finished or been called off.
 */
export function forecastKind(row: AdminScaleSchedule): ForecastKind | null {
	if (!isScaleUpPending(row.schedule.status)) { return null; }
	if (row.forecast.problem) { return 'problem'; }
	if (!row.forecast.stale && row.forecast.outcome === 'fits') { return null; }
	return !row.forecast.stale && row.forecast.outcome === 'adds-hosts' ? 'adds-hosts' : 'unknown-or-stale';
}

export function scheduleFailed(row: AdminScaleSchedule): boolean {
	return row.schedule.status === 'failed' || row.schedule.attention?.kind === 'failed';
}

export function needsAttention(row: AdminScaleSchedule): boolean {
	if (isScheduleOver(row.schedule.status)) { return false; }
	const kind = forecastKind(row);
	return scheduleFailed(row) || kind === 'problem' || kind === 'unknown-or-stale'
		|| row.schedule.attention?.kind === 'needs-replan';
}

export function willAddHosts(row: AdminScaleSchedule): boolean {
	return !isScheduleOver(row.schedule.status) && forecastKind(row) === 'adds-hosts';
}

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
