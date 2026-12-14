import { isDeletedCluster } from '@/config/clusterStatuses';
import { scheduledScalingEnabled } from '@/config/constants';
import { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { errorStatus } from '@/lib/errorStatus';
import { deviceTimeZone, formatZonedDate } from '@/lib/zonedTime';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClockIcon } from 'lucide-react';
import { scaleScheduleQueryOptions } from './queries';
import { EDITOR_NOTICE_TEXT, isScaleUpPending } from './scheduleText';

function schedulable(cluster: Cluster | undefined): cluster is Cluster {
	return scheduledScalingEnabled && !!cluster && !isDeletedCluster(cluster) && !clusterIsSelfManaged(cluster);
}

function usePendingScaleUp(cluster: Cluster | undefined) {
	const { data, error } = useQuery(scaleScheduleQueryOptions(cluster?.id, schedulable(cluster)));
	// A read refused since says this person may no longer see the schedule an earlier read showed.
	const refused = [401, 403, 404].includes(errorStatus(error) ?? 0);
	const schedule = schedulable(cluster) && !refused ? data?.schedule : undefined;
	return schedule && isScaleUpPending(schedule.status) ? schedule : undefined;
}

const schedulePage = (cluster: Cluster) => `/${cluster.organizationId}/${cluster.id}/scheduled-scaling`;

/** The cluster overview's chip while a scale-up is waiting to start. */
export function ScaleUpScheduledChip({ cluster }: { cluster: Cluster }) {
	const schedule = usePendingScaleUp(cluster);
	if (!schedule) { return null; }
	return (
		<Link
			to={schedulePage(cluster)}
			className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground hover:bg-accent hover:underline"
		>
			<CalendarClockIcon className="size-3" aria-hidden="true" />
			Scale-up scheduled · {formatZonedDate(schedule.scaleUpStartsAt, deviceTimeZone())}
		</Link>
	);
}

/**
 * The cluster editor's line beside its save control while a scale-up is waiting to start: a manual change is allowed,
 * and the schedule then needs a new plan.
 */
export function ScheduledScaleUpEditorNotice({ cluster }: { cluster: Cluster | undefined }) {
	const schedule = usePendingScaleUp(cluster);
	if (!schedule || !cluster) { return null; }
	return (
		<p className="text-sm text-muted-foreground sm:mr-auto">
			{EDITOR_NOTICE_TEXT}{' '}
			<Link to={schedulePage(cluster)} className="font-medium text-foreground underline">View schedule</Link>
		</p>
	);
}
