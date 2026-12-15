import { isDeletedCluster } from '@/config/clusterStatuses';
import { scheduledScalingEnabled } from '@/config/constants';
import { Cluster } from '@/integrations/api/api.patch';
import { readScaleScheduleRefusal } from '@/integrations/api/cluster/scaleSchedule';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { errorStatus } from '@/lib/errorStatus';
import { deviceTimeZone, formatZonedDate } from '@/lib/zonedTime';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClockIcon } from 'lucide-react';
import { answerAskedAt, scaleScheduleQueryOptions } from './queries';
import { isScaleUpPending, SIZE_LOCK_TEXT, SizeLock, sizeLockOf } from './scheduleText';

function schedulable(cluster: Cluster | undefined): cluster is Cluster {
	return scheduledScalingEnabled && !!cluster && !isDeletedCluster(cluster) && !clusterIsSelfManaged(cluster);
}

const refusedRead = (error: unknown) => [401, 403, 404].includes(errorStatus(error) ?? 0);

function useVisibleSchedule(cluster: Cluster | undefined) {
	const { data, error } = useQuery(scaleScheduleQueryOptions(cluster?.id, schedulable(cluster)));
	// A read refused since says this person may no longer see the schedule an earlier read showed.
	const refused = refusedRead(error);
	return {
		schedule: schedulable(cluster) && !refused ? data?.schedule : undefined,
		// Another failure says nothing about the schedule, so only what the cluster has, or a refusal, counts.
		answeredAt: Math.max(0, answerAskedAt(data), refused ? answerAskedAt(error) : 0),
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
	/**
	 * When the read behind the latest answer about the schedule was asked for (a stamp from `nextObservationStamp`): a
	 * refused save is held until an answer asked after it.
	 */
	answeredAt: number;
}

const NO_SIZE_LOCK: ScheduleSizeLockRead = { held: null, answeredAt: 0 };

function useSizeLockFromRead(cluster: Cluster | undefined): ScheduleSizeLockRead {
	const { schedule, answeredAt } = useVisibleSchedule(cluster);
	return { held: schedule ? sizeLockOf(schedule) : null, answeredAt };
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
