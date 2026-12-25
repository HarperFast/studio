import { Button } from '@/components/ui/button';
import { isDeletedCluster } from '@/config/clusterStatuses';
import { DrainedRestartDetail } from '@/features/cluster/components/DrainedRestartNotice';
import { describeDrainedRestart, isDrainedRestart } from '@/features/cluster/drainedRestart';
import { clusterWorkflowOutcomeQueryOptions } from '@/features/cluster/queries/clusterWorkflow';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useDismissedClusterWorkflow } from '@/features/cluster/useDismissedClusterWorkflow';
import type { Cluster } from '@/integrations/api/api.patch';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

const CLUSTER_POLL_MS = 10_000;

/** A drained restart this card saw running. `endedAt` is 0 until the cluster is let go. */
interface WatchedRestart {
	id: string;
	endedAt: number;
}

/**
 * A drained restart on the cluster's card, while it runs and once it has ended. Any other cluster mounts nothing below,
 * so a list of them reads no workflow. An ended one is recognized by the card having seen it run, or by
 * `restartStrategy` on a cluster that isn't `RUNNING` again. On a running one it says nothing, as it outlives a repair.
 */
export function ClusterRestartStatus({ cluster }: { cluster: Cluster }) {
	const { workflowId } = cluster;
	const running = isDrainedRestart(cluster);
	const [watched, setWatched] = useState<WatchedRestart | null>(null);
	if (workflowId && workflowId !== watched?.id && (running || watched)) {
		setWatched(running ? { id: workflowId, endedAt: 0 } : null);
	} else if (!workflowId && watched && !watched.endedAt) {
		setWatched({ ...watched, endedAt: Date.now() });
	}
	const leftUnfinished = cluster.restartStrategy === 'drained' && !workflowId && cluster.status !== 'RUNNING'
		&& !isDeletedCluster(cluster);
	if (!running && !leftUnfinished && !(watched && !workflowId)) {
		return null;
	}
	return (
		// Keyed, so a later one that ended unseen is read rather than the watched one kept.
		<DrainedRestartStatus
			key={String(leftUnfinished)}
			cluster={cluster}
			running={running}
			leftUnfinished={leftUnfinished}
			watched={watched}
		/>
	);
}

function DrainedRestartStatus({ cluster, running, leftUnfinished, watched }: {
	cluster: Cluster;
	running: boolean;
	leftUnfinished: boolean;
	watched: WatchedRestart | null;
}) {
	const [dismissedId, dismiss] = useDismissedClusterWorkflow(cluster.id);
	const { data: latest, dataUpdatedAt: latestReadAt } = useQuery({
		...clusterWorkflowOutcomeQueryOptions(cluster.id, cluster.workflowId),
		enabled: running || leftUnfinished || watched?.id !== dismissedId,
	});
	// A read cached before the one this card watched ended describes an earlier workflow.
	const isCurrent = running ? latest?.id === cluster.workflowId : latestReadAt >= (watched?.endedAt ?? 0);
	const workflow = isCurrent && latest && latest.id !== dismissedId ? latest : null;
	const state = describeDrainedRestart(workflow, undefined, running)?.state;
	// The list's record has no instances, whose names and statuses this shows.
	const { data: detail } = useQuery({
		...getClusterInfoQueryOptions(cluster.id, running && CLUSTER_POLL_MS),
		enabled: running || state === 'unfinished',
	});
	const shown = running || state === 'unfinished' || (state === 'finished' && workflow?.id === watched?.id);
	const view = shown && describeDrainedRestart(workflow, detail, running);
	if (!view) { return null; }
	return (
		<div role="status" className="text-xs text-muted-foreground">
			<p className="font-medium text-foreground">{view.title}</p>
			<DrainedRestartDetail view={view} organizationId={cluster.organizationId} />
			{!running && workflow && (
				// Above the card's own link, which covers all of it.
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="relative z-10 mt-2"
					onClick={() => dismiss(workflow.id)}
				>
					Dismiss
				</Button>
			)}
		</div>
	);
}
