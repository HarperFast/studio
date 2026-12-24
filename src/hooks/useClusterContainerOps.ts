import { Cluster } from '@/integrations/api/api.patch';
import { ContainerStrategy, useClusterContainerOperation } from '@/integrations/api/cluster/containerOperation';
import { ContainerAction } from '@/integrations/api/instance/containerOperation';
import { startActivity } from '@/lib/activity/activityStore';
import { settleWithError } from '@/lib/activity/settleWithError';
import { markContainerOpAccepted } from '@/lib/restart/restartTracker';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

const GERUND: Record<ContainerAction, string> = {
	stop: 'Stopping',
	start: 'Starting',
	restart: 'Restarting',
};

export interface RunClusterOpOptions {
	safeMode?: boolean;
	strategy?: ContainerStrategy;
	/** Override the display label, e.g. "Restarting in safe mode". */
	label?: string;
}

/**
 * Fires a cluster-wide container op, lists it as an activity, and invalidates the cache (mirrors
 * {@link useInstanceContainerOps}). The op is async, so "accepted" means the fan-out started; the clusters
 * list / overview poll reflect the resting state shortly after.
 */
export function useClusterContainerOps(cluster: Cluster) {
	const { mutateAsync, isPending } = useClusterContainerOperation();
	const queryClient = useQueryClient();

	const run = useCallback(
		async (action: ContainerAction, opts?: RunClusterOpOptions) => {
			const gerund = opts?.label ?? GERUND[action];
			const activity = startActivity({
				title: opts?.label ? `${opts.label}: ${cluster.name}` : `${gerund} ${cluster.name}`,
			});
			try {
				const accepted = await mutateAsync({
					clusterId: cluster.id,
					action,
					safeMode: opts?.safeMode,
					strategy: opts?.strategy,
				});
				if (action !== 'stop') {
					markContainerOpAccepted({
						clusterId: cluster.id,
						instanceIds: accepted?.instanceIds ?? [],
						label: GERUND[action],
						allAtOnce: accepted?.strategy === 'parallel',
					});
				}
				void queryClient.invalidateQueries({ queryKey: [cluster.organizationId] });
				void queryClient.invalidateQueries({ queryKey: [cluster.id] });
				activity.succeed({
					label: 'Request accepted',
					detail: `${cluster.name} is ${gerund.toLowerCase()}. Its status will update automatically.`,
				});
			} catch (error) {
				settleWithError(activity, error);
			}
		},
		[cluster.id, cluster.name, cluster.organizationId, mutateAsync, queryClient],
	);

	return { run, isPending };
}
