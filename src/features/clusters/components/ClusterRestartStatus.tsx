import { Button } from '@/components/ui/button';
import { isDeletedCluster } from '@/config/clusterStatuses';
import { DrainedRestartDetail } from '@/features/cluster/components/DrainedRestartNotice';
import { describeDrainedRestart, isDrainedRestart } from '@/features/cluster/drainedRestart';
import { latestClusterWorkflowQueryOptions } from '@/features/cluster/queries/clusterWorkflow';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useDismissedClusterWorkflow } from '@/features/cluster/useDismissedClusterWorkflow';
import type { Cluster } from '@/integrations/api/api.patch';
import { retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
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
 * so a list of them reads no workflow. An ended one is recognized by the card having seen it run, or by a cluster it
 * left without every instance running, which is when central manager keeps `restartStrategy`.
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
	const [dismissedId, dismiss] = useDismissedClusterWorkflow(cluster.id);
	const leftUnfinished = cluster.restartStrategy === 'drained' && !workflowId && !isDeletedCluster(cluster);
	const justEnded = !!watched && !workflowId && watched.id !== dismissedId;
	if (!running && !leftUnfinished && !justEnded) {
		return null;
	}
	return (
		<DrainedRestartStatus
			cluster={cluster}
			running={running}
			watched={watched}
			dismissedId={dismissedId}
			onDismiss={dismiss}
		/>
	);
}

function DrainedRestartStatus({ cluster, running, watched, dismissedId, onDismiss }: {
	cluster: Cluster;
	running: boolean;
	watched: WatchedRestart | null;
	dismissedId: string | null;
	onDismiss: (workflowId: string) => void;
}) {
	const { data: latest, dataUpdatedAt: latestReadAt } = useQuery({
		...latestClusterWorkflowQueryOptions(cluster.id, cluster.workflowId),
		// Nothing polls once it has ended, so one failed read would hide how it went.
		retry: !running && retryUnlessRejected(),
	});
	// A read cached before the one this card watched ended describes an earlier workflow.
	const isCurrent = running ? latest?.id === cluster.workflowId : latestReadAt >= (watched?.endedAt ?? 0);
	const workflow = isCurrent && latest ? latest : null;
	const state = describeDrainedRestart(workflow, undefined)?.state;
	// The list's record has no instances, whose names and statuses this shows.
	const { data: detail } = useQuery({
		...getClusterInfoQueryOptions(cluster.id, running && CLUSTER_POLL_MS),
		enabled: running || state === 'unfinished',
	});
	const ended = !running && workflow && workflow.id !== dismissedId
		&& (state === 'unfinished' || (state === 'finished' && workflow.id === watched?.id));
	const view = running || ended ? describeDrainedRestart(workflow, detail) : null;
	if (!view) { return null; }
	return (
		<div role="status" className="text-xs text-muted-foreground">
			<p className="font-medium text-foreground">{view.title}</p>
			<DrainedRestartDetail view={view} held={running} organizationId={cluster.organizationId} />
			{ended && (
				// Above the card's own link, which covers all of it.
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="relative z-10 mt-2"
					onClick={() => onDismiss(workflow.id)}
				>
					Dismiss
				</Button>
			)}
		</div>
	);
}
