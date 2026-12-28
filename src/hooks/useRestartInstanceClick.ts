import { isLocalStudio } from '@/config/constants';
import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { OverallAppSignIn } from '@/features/auth/store/authStore';
import { useRouteEntityName } from '@/hooks/useRouteEntityName';
import {
	RESTART_MARK_TTL_MS,
	useRestartInstance,
	waitUntilAnsweringAfterRestart,
} from '@/integrations/api/instance/status/restartInstance';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { startActivity } from '@/lib/activity/activityStore';
import { settleWithError } from '@/lib/activity/settleWithError';
import { markRestarting } from '@/lib/restart/restartTracker';
import { invalidateEntityQueries } from '@/react-query/invalidateEntityQueries';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useCallback } from 'react';

interface RestartInstanceClickParams extends InstanceClientConfig {
	operation: 'restart_service' | 'restart';
	onRestartedSuccessfully?: () => void;
}

interface RestartInstanceClickResponse {
	onRestartClick: () => void;
	isRestartPending: boolean;
}

export function useRestartInstanceClick({
	operation,
	instanceClient,
	onRestartedSuccessfully,
}: RestartInstanceClickParams): RestartInstanceClickResponse {
	const { clusterId, instanceId }: { clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const targetNoun = (instanceId || isLocalStudio) ? 'Instance' : 'Cluster';
	const { mutateAsync: restartInstance, isPending: isRestartPending } = useRestartInstance();
	const queryClient = useQueryClient();
	const entityName = useRouteEntityName();
	const onRestartClick = useCallback(async () => {
		const noun = targetNoun === 'Instance' ? 'instance' : 'cluster';
		const activity = startActivity({
			title: `Restarting ${entityName(noun)}`,
			detail: 'This may take up to 60 seconds.',
		});
		// Only a full `restart` takes the target down; `restart_service` keeps answering. A cluster
		// target restarts whichever member the load balancer picked, so the cluster stays reachable.
		const entityId = isLocalStudio ? OverallAppSignIn : instanceId ?? clusterId;
		let releaseTarget: (() => void) | undefined;
		// Await the mutation directly rather than using the mutate() callbacks. Those callbacks are
		// dropped if the component unmounts before the restart finishes (e.g. the user navigates to
		// another tab while the instance comes back up), which would leave the activity running forever.
		// The awaited continuation runs regardless.
		let holdUntilAnswering = false;
		try {
			if (operation === 'restart' && entityId) {
				releaseTarget = markRestarting([entityId], {
					reach: targetNoun === 'Instance' ? 'down' : 'rolling',
					ttlMs: RESTART_MARK_TTL_MS,
				});
			}
			await restartInstance({
				operation,
				replicated: operation === 'restart_service' && targetNoun === 'Cluster',
				instanceClient,
				onSlowToReturn: () =>
					activity.update({
						detail: `Harper accepted the restart, but the ${noun} isn't back yet. Still waiting for it.`,
					}),
			});
			// Releasing a tracked target refetches its queries (`onRestartSettled`); invalidating it here
			// too would cancel those refetches and resend them.
			for (const id of [clusterId, instanceId]) {
				if (!releaseTarget || id !== entityId) {
					void invalidateEntityQueries(queryClient, id);
				}
			}
			activity.succeed({ detail: `The ${noun} restarted.` });
			onRestartedSuccessfully?.();
		} catch (error) {
			settleWithError(activity, error);
			// A gateway can lose the answer to a restart that ran and took the target down mid-reply, so the
			// mark holds until the target answers again, as it would after an accepted restart.
			holdUntilAnswering = isUnansweredWrite(error);
		} finally {
			if (releaseTarget && holdUntilAnswering) {
				void waitUntilAnsweringAfterRestart({ instanceClient }).then(releaseTarget, releaseTarget);
			} else {
				// Released on failure too: once the restart has failed, or the watch for its target has given up,
				// the errors that follow are real.
				releaseTarget?.();
			}
		}
	}, [
		clusterId,
		entityName,
		instanceClient,
		instanceId,
		onRestartedSuccessfully,
		operation,
		queryClient,
		restartInstance,
		targetNoun,
	]);

	return {
		onRestartClick,
		isRestartPending,
	};
}
