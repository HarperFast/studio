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
import { scaleScheduleQueryOptions } from './queries';
import { isScaleUpPending, SIZE_LOCK_TEXT, SizeLock, sizeLockOf } from './scheduleText';

function schedulable(cluster: Cluster | undefined): cluster is Cluster {
	return scheduledScalingEnabled && !!cluster && !isDeletedCluster(cluster) && !clusterIsSelfManaged(cluster);
}

/** The schedule this person may see, and when the read last answered, whatever it said. */
function useVisibleSchedule(cluster: Cluster | undefined) {
	const { data, error, dataUpdatedAt, errorUpdatedAt } = useQuery(
		scaleScheduleQueryOptions(cluster?.id, schedulable(cluster)),
	);
	// A read refused since says this person may no longer see the schedule an earlier read showed.
	const refused = [401, 403, 404].includes(errorStatus(error) ?? 0);
	return {
		schedule: schedulable(cluster) && !refused ? data?.schedule : undefined,
		readAt: Math.max(dataUpdatedAt, errorUpdatedAt),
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
	/** When the schedule read last answered; a refused save is held only until a read newer than it. */
	readAt: number;
}

const NO_SIZE_LOCK: ScheduleSizeLockRead = { held: null, readAt: 0 };

function useSizeLockFromRead(cluster: Cluster | undefined): ScheduleSizeLockRead {
	const { schedule, readAt } = useVisibleSchedule(cluster);
	return { held: schedule ? sizeLockOf(schedule) : null, readAt };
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

/** The control plane refused a capacity change because the cluster has an unfinished schedule. */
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
