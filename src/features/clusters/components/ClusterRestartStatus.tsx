import { Button } from '@/components/ui/button';
import { DrainedRestartDetail } from '@/features/cluster/components/DrainedRestartNotice';
import { describeDrainedRestart, isDrainedRestart } from '@/features/cluster/drainedRestart';
import { latestClusterWorkflowQueryOptions } from '@/features/cluster/queries/clusterWorkflow';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useDismissedClusterWorkflow } from '@/features/cluster/useDismissedClusterWorkflow';
import type { Cluster } from '@/integrations/api/api.patch';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

const CLUSTER_POLL_MS = 10_000;

/**
 * A drained restart on the cluster's card, while it runs and once it has ended early. Any other cluster mounts nothing
 * below, so a list of them reads no workflow. An ended one is recognized by the card having seen it run, or by a
 * cluster it left without every instance running, which is when central manager keeps `restartStrategy`.
 */
export function ClusterRestartStatus({ cluster }: { cluster: Cluster }) {
	const running = isDrainedRestart(cluster);
	const [seenId, setSeenId] = useState<string | null>(null);
	if (running && cluster.workflowId && cluster.workflowId !== seenId) {
		setSeenId(cluster.workflowId);
	}
	const leftUnfinished = cluster.restartStrategy === 'drained' && !cluster.workflowId;
	if (!running && !leftUnfinished && !(seenId && !cluster.workflowId)) {
		return null;
	}
	return <DrainedRestartStatus cluster={cluster} running={running} expectedId={cluster.workflowId ?? seenId} />;
}

function DrainedRestartStatus({ cluster, running, expectedId }: {
	cluster: Cluster;
	running: boolean;
	/** The restart this card is following. Unknown on a visit after it ended, when the cluster's last workflow is it. */
	expectedId: string | null;
}) {
	const { data: latest } = useQuery(latestClusterWorkflowQueryOptions(cluster.id, cluster.workflowId));
	// The list's record has no instances, whose names and statuses this shows.
	const { data: detail } = useQuery(getClusterInfoQueryOptions(cluster.id, running && CLUSTER_POLL_MS));
	const [dismissedId, dismiss] = useDismissedClusterWorkflow(cluster.id);
	const workflow = latest && (!expectedId || latest.id === expectedId) ? latest : null;
	if (!running && (!workflow || workflow.id === dismissedId)) { return null; }
	const view = describeDrainedRestart(workflow, detail);
	if (!view || (!running && view.state !== 'unfinished')) { return null; }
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
