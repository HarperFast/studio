import { ProgressBar } from '@/components/ProgressBar';
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { getClusterRestartTargets } from '@/hooks/getClusterRestartTargets';
import { Instance } from '@/integrations/api/api.patch';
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
import {
	isConfigurationRefusalStatus,
	refusingReplicationPeers,
	setConfiguration,
	shouldFanOutSetConfiguration,
} from '@/integrations/api/instance/status/setConfiguration';
import { acknowledgedReplicationNodes, reportedReplicationNodes } from '@/integrations/api/replication';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { pluralize } from '@/lib/pluralize';
import { markRestarting } from '@/lib/restart/restartTracker';
import { sleep } from '@/lib/sleep';
import { describeError } from '@/react-query/queryClient';
import { useQueryClient } from '@tanstack/react-query';
import { type AxiosInstance, isAxiosError } from 'axios';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';

interface RollingConfigUpdateParams {
	onRestartedSuccessfully?: () => void;
	/** `restart_service` leaves Harper's main thread running, so settings it reads only at startup need `restart`. */
	restartOperation?: 'restart_service' | 'restart';
	/** Called with Harper's own reason when an instance refused the write, so a page can show it beside the edit. */
	onRefused?: (message: string) => void;
}

interface RollingConfigUpdateResponse {
	/** Settles once the attempt is over, whatever its outcome; `onRestartedSuccessfully` says it reached every instance. */
	onConfigUpdate: (params: Record<string, unknown>) => Promise<void>;
	isPending: boolean;
}

const MAY_BE_PENDING =
	'Instances that were not restarted may already have the new configuration saved, and will apply it the next time they restart.';
const MAY_BE_PENDING_BESIDE_REFUSAL =
	'Instances that were not restarted and did not refuse the change may already have the new configuration saved, and will apply it the next time they restart.';

interface PendingConfigurationParams {
	allInstances: Instance[];
	restartedIds: ReadonlySet<string>;
	/** Whether it was a refusal, per instance Studio's own write failed on. Being later, it outranks the fan-out. */
	ownWriteRefused: ReadonlyMap<string, boolean>;
	/** Lower-cased nodes whose refusal of the fan-out stands. */
	refusingNodes: ReadonlySet<string>;
	/** Lower-cased nodes the fan-out reported on; undefined when it may have reached others too. */
	fanOutNodes: ReadonlySet<string> | undefined;
}

/**
 * The note that members Studio did not restart may hold the change unapplied, or undefined when every one of them
 * refused it. They are each listed instance not restarted and not leaving the cluster, and each node the fan-out
 * reported on that the cluster does not list. A fan-out that may have reached nodes it did not name keeps the note.
 */
function describePendingConfiguration(
	{ allInstances, restartedIds, ownWriteRefused, refusingNodes, fanOutNodes }: PendingConfigurationParams,
): string | undefined {
	const refused: boolean[] = [];
	for (const instance of allInstances) {
		if (restartedIds.has(instance.id) || (instance.status && deletedClusterStatuses.includes(instance.status))) {
			continue;
		}
		const node = instance.replicationFqdn?.toLowerCase();
		refused.push(ownWriteRefused.get(instance.id) ?? (!!node && refusingNodes.has(node)));
	}
	const listedNodes = new Set(allInstances.map(instance => instance.replicationFqdn?.toLowerCase()));
	for (const node of new Set([...fanOutNodes ?? [], ...refusingNodes])) {
		if (!listedNodes.has(node)) {
			refused.push(refusingNodes.has(node));
		}
	}
	if (fanOutNodes && refused.every(Boolean)) {
		return undefined;
	}
	return refused.some(Boolean) ? MAY_BE_PENDING_BESIDE_REFUSAL : MAY_BE_PENDING;
}

// 400 is a setting Harper rejects; 409 one an environment variable defines (`Cannot set …: HARPER_SET_CONFIG defines it`,
// harper `config/configUtils.ts`).
function describeRefusal(error: unknown): string | undefined {
	const status = isAxiosError(error) ? error.response?.status : undefined;
	return isConfigurationRefusalStatus(status) ? describeError(error).message : undefined;
}

interface RestartTarget {
	entityId: string;
	instanceClient: AxiosInstance;
	replicationFqdn?: string;
}

interface RollingConfigUpdatePlan {
	allInstances: Instance[];
	targets: RestartTarget[];
	fanOutAfterCanary: boolean;
}

async function planRollingConfigUpdate(
	operationsParams: InstanceClientIdConfig & InstanceTypeConfig,
): Promise<RollingConfigUpdatePlan> {
	if (operationsParams.entityType !== 'cluster') {
		return {
			allInstances: [{ id: operationsParams.entityId, status: 'RUNNING' } as Instance],
			targets: [{ entityId: operationsParams.entityId, instanceClient: operationsParams.instanceClient }],
			fanOutAfterCanary: false,
		};
	}
	const { allInstances, targets } = await getClusterRestartTargets(operationsParams.entityId);
	return {
		allInstances,
		targets: targets.map(({ instance, instanceClient }) => ({
			entityId: instance.id,
			instanceClient,
			replicationFqdn: instance.replicationFqdn,
		})),
		fanOutAfterCanary: shouldFanOutSetConfiguration(allInstances),
	};
}

export function useRollingConfigUpdate(
	{ onRestartedSuccessfully, restartOperation = 'restart_service', onRefused }: RollingConfigUpdateParams = {},
): RollingConfigUpdateResponse {
	const operationsParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const [isPending, setIsPending] = useState(false);
	const onConfigUpdate = useCallback(async (params: Record<string, unknown>) => {
		setIsPending(true);

		let canceled = false;
		const toastConfig = {
			duration: 60_000,
			action: {
				label: 'Cancel',
				onClick: () => {
					canceled = true;
				},
			},
		};

		// Once Cancel is clicked its toast is gone, and a progress toast offering Cancel again would read as if
		// it had not landed: say so instead.
		const progress = (description: string, onceCanceled = description) =>
			canceled
				? {
					duration: toastConfig.duration,
					description: `${onceCanceled} Cancelled: no other instance will be updated.`.trim(),
				}
				: { ...toastConfig, description };

		const toastId = toast.loading('Restarting', {
			...toastConfig,
			description: (
				<ProgressBar
					animated={true}
					width="0%"
				/>
			),
		});

		let releaseCluster: (() => void) | undefined;
		try {
			let plan: RollingConfigUpdatePlan;
			try {
				plan = await planRollingConfigUpdate(operationsParams);
			} catch {
				toast.error('Error', {
					id: toastId,
					description: "Could not load the cluster's instances, so no configuration was changed.",
					duration: 10_000,
					action: {
						label: 'Dismiss',
						onClick: () => toast.dismiss(),
					},
				});
				return;
			}
			const { allInstances, targets, fanOutAfterCanary } = plan;
			const takesDown = restartOperation === 'restart';
			if (takesDown && operationsParams.entityType === 'cluster') {
				releaseCluster = markRestarting([operationsParams.entityId], {
					reach: targets.length === 1 ? 'down' : 'rolling',
					ttlMs: (targets.length + 1) * RESTART_MARK_TTL_MS,
				});
			}
			let fanOutAttempted = false;
			let acknowledged = new Set<string>();
			let peerRefusals = new Map<string, string>();
			// Nodes Studio's own write answered for: a refusal the fan-out reported for one no longer stands once that
			// write landed, and is already said once it refused too.
			const answeredNodes = new Set<string>();
			const restartedIds = new Set<string>();
			const ownWriteRefused = new Map<string, boolean>();
			// No node is reached until a fan-out runs.
			let fanOutNodes: ReadonlySet<string> | undefined = new Set<string>();
			let instancesRestarted = 0;
			let instancesUnanswered = 0;
			let instancesFailed = 0;
			let instancesUntouched: number | undefined;
			let instancesStoppedOnNoVerdict = false;
			let writtenBeforeCancel = false;
			let refusal: string | undefined;

			for (let i = 0; i < targets.length; i++) {
				const { entityId, instanceClient, replicationFqdn } = targets[i];
				if (canceled) {
					break;
				}
				toast.loading(`Updating Instance ${i + 1} of ${targets.length}`, {
					...toastConfig,
					id: toastId,
					description: (
						<ProgressBar
							animated={true}
							width={(i === 0 ? 0 : (i / targets.length * 100)) + '%'}
						/>
					),
				});
				let restarted = false;
				let restartSent = false;
				let releaseTarget: (() => void) | undefined;
				let writing = false;
				try {
					// Make sure the instance is responding. Ungated, so an instance central manager already reports as
					// restarting fails here instead of stalling the save.
					await getInstanceUserInfo({
						instanceClient,
						skipRestartGate: true,
					});
					if (canceled) {
						break;
					}

					if (!replicationFqdn || !acknowledged.has(replicationFqdn.toLowerCase())) {
						writing = true;
						await setConfiguration({
							...params,
							instanceClient,
						});
						writing = false;
						if (replicationFqdn) {
							answeredNodes.add(replicationFqdn.toLowerCase());
						}
						if (canceled) {
							writtenBeforeCancel = true;
							break;
						}
					}
					// Then restart it. Marked only now: a `down` mark would refuse the configuration write above.
					if (takesDown) {
						// With no other member left answering, the cluster is down while this one restarts.
						const othersAnswering = instancesRestarted + instancesUnanswered + targets.length - i - 1;
						releaseTarget = markRestarting(
							operationsParams.entityType === 'cluster' && othersAnswering === 0
								? [entityId, operationsParams.entityId]
								: [entityId],
							{ reach: 'down', ttlMs: RESTART_MARK_TTL_MS },
						);
					}
					restartSent = true;
					await restartInstance({
						operation: restartOperation,
						replicated: false,
						instanceClient,
						onSlowToReturn: () =>
							toast.loading(`Waiting On Instance ${i + 1} of ${targets.length}`, {
								id: toastId,
								...progress("It accepted the restart but isn't back yet."),
							}),
					});
					instancesRestarted += 1;
					restartedIds.add(entityId);
					restarted = true;
				} catch (error) {
					if (error instanceof RestartUnconfirmedError) {
						// It may still be down: updating the next one could leave no member serving. A canary that is
						// not back never proved it can run the configuration, so it is not fanned out either.
						instancesUntouched = targets.length - i - 1;
						break;
					}
					const unanswered = isUnansweredWrite(error);
					instancesUnanswered += unanswered ? 1 : 0;
					instancesFailed += unanswered ? 0 : 1;
					if (writing) {
						const ownRefusal = describeRefusal(error);
						// Only the first refusal of Studio's own is reported, so only its node is covered by it.
						if (ownRefusal && !refusal && replicationFqdn) {
							answeredNodes.add(replicationFqdn.toLowerCase());
						}
						// Anything but a refusal may have saved it, whatever the fan-out said for this node.
						ownWriteRefused.set(entityId, !!ownRefusal);
						refusal ??= ownRefusal;
					}
					if (unanswered && restartSent) {
						// The restart may have run onto a configuration that broke it: wait, and stop if it never answers.
						toast.loading(`Could Not Confirm Instance ${i + 1} of ${targets.length}`, {
							id: toastId,
							...progress('Waiting for it to answer before carrying on.', 'Waiting for it to answer.'),
						});
						const back = await waitUntilAnsweringAfterRestart({ instanceClient }).then(() => true, () => false);
						if (!back) {
							instancesUntouched = targets.length - i - 1;
							instancesStoppedOnNoVerdict = true;
							break;
						}
					}
					if (i + 1 !== targets.length) {
						// If it fails to restart, or wasn't available, warn for a bit then move on.
						const verdict = unanswered ? 'Could Not Confirm' : 'Failed Restarting';
						toast.loading(`${verdict} Instance ${i + 1} of ${targets.length}`, {
							id: toastId,
							...progress('We will carry on momentarily.', ''),
						});
						await sleep(3000);
					}
				} finally {
					releaseTarget?.();
				}

				// The configuration spreads only once an instance has come back up running it, and a
				// later target skips its own write only if replication acknowledged that exact node.
				if (restarted && fanOutAfterCanary && !fanOutAttempted && !canceled) {
					fanOutAttempted = true;
					toast.loading('Saving configuration to the cluster', {
						...toastConfig,
						id: toastId,
						description: (
							<ProgressBar
								animated={true}
								width={((i + 1) / targets.length * 100) + '%'}
							/>
						),
					});
					// Kept failures, so the peers that applied it still skip their write and a peer's refusal can be told
					// from one that was only unreachable.
					acknowledged = await setConfiguration({
						...params,
						replicated: true,
						instanceClient,
					}, { keepReplicationFailures: true }).then(response => {
						peerRefusals = refusingReplicationPeers(response);
						fanOutNodes = reportedReplicationNodes(response);
						return acknowledgedReplicationNodes(response);
					}, error => {
						refusal ??= describeRefusal(error);
						// It names no peer, but may have reached some before it failed.
						fanOutNodes = undefined;
						return new Set<string>();
					});
				}
			}

			const standingPeerRefusals = [...peerRefusals].filter(([node]) => !answeredNodes.has(node));
			refusal = [refusal, ...standingPeerRefusals.map(([, line]) => line)]
				.filter(excludeFalsy)
				.join('\n') || undefined;
			if (refusal) {
				onRefused?.(refusal);
			}
			const pendingNote = fanOutAttempted || writtenBeforeCancel
				? describePendingConfiguration({
					allInstances,
					restartedIds,
					ownWriteRefused,
					refusingNodes: new Set(standingPeerRefusals.map(([node]) => node)),
					fanOutNodes,
				})
				: undefined;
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
			}, 'updated');
			if (canceled && !uncertain) {
				toast.error('Cancelled', {
					id: toastId,
					description: `The config update was partially cancelled.${pendingNote ? ` ${pendingNote}` : ''}${
						refusal ? `\nHarper refused the change: ${refusal}` : ''
					}`,
					duration: 10_000,
					action: {
						label: 'Dismiss',
						onClick: () => toast.dismiss(),
					},
				});
			} else if (allInstances.length > 0 && allInstances.length === instancesRestarted && !refusal) {
				onRestartedSuccessfully?.();
				toast.success('Success', {
					id: toastId,
					description: `Your configuration has been updated successfully!`,
					duration: 10_000,
					action: {
						label: 'Dismiss',
						onClick: () => toast.dismiss(),
					},
				});
			} else {
				const allTheInstances = pluralize(allInstances.length, 'instance', 'instances');
				const someRunningInstancesWere = pluralize(
					instancesRestarted,
					'"RUNNING" instance was',
					'"RUNNING" instances were',
				);
				toast.error(uncertain?.title ?? 'Error', {
					id: toastId,
					description: (uncertain?.description
						?? `Failed to fully update cluster.\n`
							+ ([
								allInstances.length === 0 && 'No instances were found within the cluster to restart.',
								targets.length === 0
								&& `No instances were in a "RUNNING" state with an address, of ${allTheInstances}.`,
								allInstances.length !== instancesRestarted
								&& `Only ${someRunningInstancesWere} restarted of ${allTheInstances}.`,
							].filter(excludeFalsy).shift() || ''))
						+ (refusal ? `\nHarper refused the change: ${refusal}` : '')
						+ (pendingNote ? '\n' + pendingNote : ''),
					duration: 10_000,
					action: {
						label: 'Dismiss',
						onClick: () => toast.dismiss(),
					},
				});
			}
		} finally {
			releaseCluster?.();
			setIsPending(false);
			void queryClient.invalidateQueries({ queryKey: ['get_configuration', operationsParams.entityId] });
		}
	}, [operationsParams, onRestartedSuccessfully, onRefused, queryClient, restartOperation]);

	return {
		onConfigUpdate,
		isPending,
	};
}
