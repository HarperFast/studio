import { isDeletedCluster } from '@/config/clusterStatuses';
import { scheduledScalingEnabled } from '@/config/constants';
import { Cluster } from '@/integrations/api/api.patch';
import { readScaleScheduleRefusal, ScaleScheduleRead } from '@/integrations/api/cluster/scaleSchedule';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { errorStatus } from '@/lib/errorStatus';
import { deviceTimeZone, formatZonedDate } from '@/lib/zonedTime';
import { QueryState, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClockIcon } from 'lucide-react';
import { scaleScheduleQueryKey, scaleScheduleQueryOptions } from './queries';
import { isScaleUpPending, SIZE_LOCK_TEXT, SizeLock, sizeLockOf } from './scheduleText';

function schedulable(cluster: Cluster | undefined): cluster is Cluster {
	return scheduledScalingEnabled && !!cluster && !isDeletedCluster(cluster) && !clusterIsSelfManaged(cluster);
}

const refusedRead = (error: unknown) => [401, 403, 404].includes(errorStatus(error) ?? 0);

/**
 * How many times the schedule read has answered with what the cluster has, or with this person no longer seeing it. A
 * read that fails otherwise says nothing about a schedule a refused save showed exists.
 */
export function scheduleReadAnswers(state: QueryState<ScaleScheduleRead> | undefined): number {
	if (!state) { return 0; }
	return state.dataUpdateCount + (state.status === 'error' && refusedRead(state.error) ? state.errorUpdateCount : 0);
}

function useVisibleSchedule(cluster: Cluster | undefined) {
	const { data, error } = useQuery(scaleScheduleQueryOptions(cluster?.id, schedulable(cluster)));
	const state = useQueryClient().getQueryState<ScaleScheduleRead>(scaleScheduleQueryKey(cluster?.id ?? ''));
	// A read refused since says this person may no longer see the schedule an earlier read showed.
	return {
		schedule: schedulable(cluster) && !refusedRead(error) ? data?.schedule : undefined,
		answers: scheduleReadAnswers(state),
	};
}

function usePendingScaleUp(cluster: Cluster | undefined) {
	const { schedule } = useVisibleSchedule(cluster);
	return schedule && isScaleUpPending(schedule.status) ? schedule : undefined;
}

const schedulePage = (organizationId: string, clusterId: string) => `/${organizationId}/${clusterId}/scheduled-scaling`;

export function ScaleUpScheduledChip({ cluster }: { cluster: Cluster }) {
	const schedule = usePendingScaleUp(cluster);
	if (!schedule) { return null; }
	return (
		<Link
			to={schedulePage(cluster.organizationId, cluster.id)}
			className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground hover:bg-accent hover:underline"
		>
			<CalendarClockIcon className="size-3" aria-hidden="true" />
			Scale-up scheduled · {formatZonedDate(schedule.scaleUpStartsAt, deviceTimeZone())}
		</Link>
	);
}

export interface ScheduleSizeLockRead {
	held: SizeLock | null;
	/** `scheduleReadAnswers`: a refused save is held until the read answers again. */
	answers: number;
}

const NO_SIZE_LOCK: ScheduleSizeLockRead = { held: null, answers: 0 };

function useSizeLockFromRead(cluster: Cluster | undefined): ScheduleSizeLockRead {
	const { schedule, answers } = useVisibleSchedule(cluster);
	return { held: schedule ? sizeLockOf(schedule) : null, answers };
}

/**
 * Whether, and why, the cluster editor must leave the cluster's size alone: its schedule is anything but finished or
 * cancelled. A read that has shown no schedule (failed, or refused) locks nothing, since the control plane refuses the
 * change itself (`scale-schedule-active`). Chosen once from the build's flag, so with it off the editor runs no query
 * for it at all.
 */
export const useScheduleSizeLock: (cluster: Cluster | undefined) => ScheduleSizeLockRead = scheduledScalingEnabled
	? useSizeLockFromRead
	: () => NO_SIZE_LOCK;

export function isScheduleSizeLockRefusal(error: unknown): boolean {
	return readScaleScheduleRefusal(error)?.code === 'scale-schedule-active';
}

/** Beside the cluster editor's save; `alert` when it answers a save the control plane just refused. */
export function ScheduleSizeLockNotice({ organizationId, clusterId, lock, alert = false }: {
	organizationId: string;
	clusterId: string;
	lock: SizeLock;
	alert?: boolean;
}) {
	return (
		<p role={alert ? 'alert' : undefined} className="text-sm text-muted-foreground sm:mr-auto">
			{SIZE_LOCK_TEXT[lock]}{' '}
			<Link to={schedulePage(organizationId, clusterId)} className="font-medium text-foreground underline">
				View schedule
			</Link>
		</p>
	);
}
