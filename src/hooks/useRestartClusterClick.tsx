import { ClusterRestartTargets, getClusterRestartTargets } from '@/hooks/getClusterRestartTargets';
import { useRouteEntityName } from '@/hooks/useRouteEntityName';
import { getInstanceUserInfo } from '@/integrations/api/instance/status/getInstanceUserInfo';
import {
	RESTART_MARK_TTL_MS,
	restartInstance,
	waitUntilAnsweringAfterRestart,
} from '@/integrations/api/instance/status/restartInstance';
import {
	describeUncertainRollingOutcome,
	RestartUnconfirmedError,
} from '@/integrations/api/instance/status/restartUnconfirmed';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { type ActivityProgress, LOST_TRACK_DETAIL, startActivity } from '@/lib/activity/activityStore';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { pluralize } from '@/lib/pluralize';
import { markRestarting } from '@/lib/restart/restartTracker';
import { sleep } from '@/lib/sleep';
import { useParams } from '@tanstack/react-router';
import { useCallback, useState } from 'react';

interface RestartClusterClickParams {
	onRestartedSuccessfully?: () => void;
}

interface RestartClusterClickResponse {
	onRestartClick: () => void;
	isRestartPending: boolean;
}

export function useRestartClusterClick(
	{ onRestartedSuccessfully }: RestartClusterClickParams = {},
): RestartClusterClickResponse {
	const { clusterId }: { clusterId?: string } = useParams({ strict: false });
	const entityName = useRouteEntityName();
	const [isRestartPending, setIsRestartPending] = useState(false);
	const onRestartClick = useCallback(async () => {
		if (!clusterId) {
			throw new Error('clusterId must be set in the route to invoke useRestartClusterClick');
		}
		setIsRestartPending(true);

		let canceled = false;
		const pause = new AbortController();
		let step: Parameters<typeof report> = [''];
		const activity = startActivity({
			title: `Restarting ${entityName('cluster')}`,
			onCancel: () => {
				canceled = true;
				report(...step);
				pause.abort();
			},
		});
		// `next` says what follows, which a Cancel makes untrue.
		function report(text: string, next = '', progress?: ActivityProgress) {
			step = [text, next];
			activity.update({
				detail: !canceled ? text + next : `${text} No ${text && 'other '}instance will be restarted.`.trim(),
				progress,
			});
		}

		try {
			let plan: ClusterRestartTargets;
			try {
				plan = await getClusterRestartTargets(clusterId);
			} catch {
				activity.fail({ detail: "Could not load the cluster's instances, so nothing was restarted." });
				return;
			}
			const { allInstances, targets } = plan;
			let instancesRestarted = 0;
			let instancesUnanswered = 0;
			let instancesFailed = 0;
			let instancesUntouched: number | undefined;
			let instancesStoppedOnNoVerdict = false;

			// One instance at a time, so the cluster stays reachable through the others unless it has only
			// one. The TTLs only matter if this loop dies without reaching `finally`.
			const releaseCluster = markRestarting([clusterId], {
				reach: targets.length === 1 ? 'down' : 'rolling',
				ttlMs: (targets.length + 1) * RESTART_MARK_TTL_MS,
			});

			try {
				for (let i = 0; i < targets.length; i++) {
					const { instance, instanceClient } = targets[i];
					if (!canceled) {
						const nth = `instance ${i + 1} of ${targets.length}`;
						report(`Restarting ${nth}.`, undefined, { done: i, total: targets.length });
						let releaseInstance: (() => void) | undefined;
						try {
							// Make sure the instance is responding. Ungated, so an instance central manager already
							// reports as restarting fails here instead of stalling the loop.
							await getInstanceUserInfo({
								instanceClient,
								skipRestartGate: true,
							});
							if (canceled) {
								break;
							}
							// With no other member left answering, the cluster is down while this one restarts.
							const othersAnswering = instancesRestarted + instancesUnanswered + targets.length - i - 1;
							releaseInstance = markRestarting(othersAnswering === 0 ? [instance.id, clusterId] : [instance.id], {
								reach: 'down',
								ttlMs: RESTART_MARK_TTL_MS,
							});
							// Then restart it.
							await restartInstance({
								operation: 'restart',
								replicated: false,
								instanceClient,
								onSlowToReturn: () => report(`Waiting for ${nth}. It accepted the restart but isn't back yet.`),
							});
							instancesRestarted += 1;
						} catch (error) {
							if (error instanceof RestartUnconfirmedError) {
								// It may still be down: restarting the next one could leave no member serving.
								instancesUntouched = targets.length - i - 1;
								break;
							}
							const unanswered = isUnansweredWrite(error);
							instancesUnanswered += unanswered ? 1 : 0;
							instancesFailed += unanswered ? 0 : 1;
							if (unanswered) {
								// A gateway can lose the answer to a restart that ran and took this member down, so it
								// stays marked, and the next one waits, until it answers again or the watch gives up.
								report(`Could not confirm ${nth}. Waiting for it to answer.`);
								const back = await waitUntilAnsweringAfterRestart({ instanceClient }).then(() => true, () => false);
								if (!back) {
									// As down as a member that accepted the restart and is not back: stop here too.
									instancesUntouched = targets.length - i - 1;
									instancesStoppedOnNoVerdict = true;
									break;
								}
							}
							if (i + 1 !== targets.length && !canceled) {
								// If it fails to restart, or wasn't available, warn for a bit then move on.
								report(
									unanswered ? `Could not confirm ${nth}.` : `Failed to restart ${nth}.`,
									' Carrying on in a moment.',
								);
								await sleep(3000, pause.signal);
							}
						} finally {
							releaseInstance?.();
						}
					}
				}
			} finally {
				// Releasing refetches the cluster's queries (`onRestartSettled`).
				releaseCluster();
			}

			const untouched = targets.length - instancesRestarted - instancesFailed;
			const uncertain = describeUncertainRollingOutcome({
				total: allInstances.length,
				confirmed: instancesRestarted,
				failed: instancesFailed,
				unanswered: instancesUnanswered,
				untouched: instancesUntouched,
				stoppedOnNoVerdict: instancesStoppedOnNoVerdict,
				// Every member Cancel reached first lands in none of the counts.
				canceled: canceled && instancesUntouched === undefined
					? targets.length - instancesRestarted - instancesFailed - instancesUnanswered
					: 0,
			}, 'restarted');
			if (uncertain) {
				activity.unknown({ label: uncertain.title, detail: uncertain.description });
			} else if (allInstances.length > 0 && allInstances.length === instancesRestarted) {
				activity.succeed({ detail: `${pluralize(instancesRestarted, 'instance', 'instances')} restarted.` });
				onRestartedSuccessfully?.();
			} else if (canceled && untouched > 0) {
				const outcome = {
					detail: [
						`${instancesRestarted} of ${pluralize(targets.length, 'instance', 'instances')} restarted.`,
						instancesFailed > 0 && `${pluralize(instancesFailed, 'instance', 'instances')} failed to restart.`,
						`${pluralize(untouched, 'instance was', 'instances were')} left alone.`,
					].filter(excludeFalsy).join(' '),
				};
				// An instance that failed may be down, so a Cancel doesn't make the result any quieter.
				if (instancesFailed > 0) {
					activity.fail({ ...outcome, label: 'Cancelled after a failure' });
				} else {
					activity.cancelled(outcome);
				}
			} else {
				const allTheInstances = pluralize(allInstances.length, 'instance', 'instances');
				const someRunningInstancesWere = pluralize(
					instancesRestarted,
					'"RUNNING" instance was',
					'"RUNNING" instances were',
				);
				activity.fail({
					label: instancesRestarted > 0 ? 'Not fully restarted' : undefined,
					detail: allInstances.length === 0
						? 'No instances were found within the cluster to restart.'
						: targets.length === 0
						? `No instances were in a "RUNNING" state with an address, of ${allTheInstances}.`
						: `Only ${someRunningInstancesWere} restarted of ${allTheInstances}.`,
				});
			}
		} finally {
			activity.unknown({ detail: LOST_TRACK_DETAIL });
			setIsRestartPending(false);
		}
	}, [clusterId, entityName, onRestartedSuccessfully]);

	return {
		onRestartClick,
		isRestartPending,
	};
}
