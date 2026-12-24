import { Instance } from '@/integrations/api/api.patch';
import { ContainerAction, useInstanceContainerOperation } from '@/integrations/api/instance/containerOperation';
import { startActivity } from '@/lib/activity/activityStore';
import { settleWithError } from '@/lib/activity/settleWithError';
import { markContainerOpAccepted } from '@/lib/restart/restartTracker';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useCallback } from 'react';

const GERUND: Record<ContainerAction, string> = {
	stop: 'Stopping',
	start: 'Starting',
	restart: 'Restarting',
};

export interface RunContainerOpOptions {
	/** start/restart only; omit for stop. Explicit false exits safe mode. */
	safeMode?: boolean;
	/** Override the display label, e.g. "Restarting in safe mode". */
	label?: string;
}

/**
 * Fires an instance container op, lists it as an activity, and invalidates the cache, mirroring
 * {@link useRestartInstanceClick}. The op is async backend-side, so "accepted" means the instance entered its
 * transitional state; the instances-page poll reflects the resting state shortly after.
 */
export function useInstanceContainerOps(instance: Instance) {
	const { clusterId }: { clusterId?: string } = useParams({ strict: false });
	const { mutateAsync, isPending } = useInstanceContainerOperation();
	const queryClient = useQueryClient();

	const run = useCallback(
		async (action: ContainerAction, opts?: RunContainerOpOptions) => {
			const gerund = opts?.label ?? GERUND[action];
			const target = instance.name ?? instance.id;
			const activity = startActivity({
				title: opts?.label ? `${opts.label}: ${target}` : `${gerund} ${target}`,
			});
			try {
				await mutateAsync({ instanceId: instance.id, action, safeMode: opts?.safeMode });
				if (action !== 'stop') {
					markContainerOpAccepted({ instanceIds: [instance.id], label: GERUND[action], allAtOnce: true });
				}
				// clusterId is optional (useParams strict:false); guard so we don't invalidate [undefined].
				if (clusterId) {
					void queryClient.invalidateQueries({ queryKey: [clusterId] });
				}
				void queryClient.invalidateQueries({ queryKey: [instance.id] });
				activity.succeed({
					label: 'Request accepted',
					detail: `${target} is ${gerund.toLowerCase()}. Its status will update automatically.`,
				});
			} catch (error) {
				settleWithError(activity, error);
			}
		},
		[clusterId, instance.id, instance.name, mutateAsync, queryClient],
	);

	return { run, isPending };
}
