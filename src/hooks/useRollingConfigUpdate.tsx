import { ProgressBar } from '@/components/ProgressBar';
import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { describePendingConfiguration } from '@/hooks/describePendingConfiguration';
import { getClusterRestartTargets } from '@/hooks/getClusterRestartTargets';
import { Instance } from '@/integrations/api/api.patch';
import { ConfigurationInfoResponse, readConfiguration } from '@/integrations/api/instance/status/getConfiguration';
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
import { errorStatus } from '@/lib/errorStatus';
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

type Settings = Record<string, unknown>;

/**
 * Settings to save on every instance, or a function that works out one instance's from the configuration it holds. That
 * can throw to leave the instance as it is, and gets no `instance` on an instance's own page.
 */
type ConfigUpdate =
	| Settings
	| ((configuration: ConfigurationInfoResponse, instance?: Instance) => Settings & { replicated?: never });

interface RollingConfigUpdateResponse {
	/** Settles once the attempt is over, whatever its outcome; `onRestartedSuccessfully` says it reached every instance. */
	onConfigUpdate: (update: ConfigUpdate) => Promise<void>;
	isPending: boolean;
}

// 400 is a setting Harper rejects; 409 one an environment variable defines (`Cannot set …: HARPER_SET_CONFIG defines it`,
// harper `config/configUtils.ts`).
function describeRefusal(error: unknown): string | undefined {
	const status = isAxiosError(error) ? error.response?.status : undefined;
	return isConfigurationRefusalStatus(status) ? describeError(error).message : undefined;
}

interface RestartTarget {
	entityId: string;
	instance?: Instance;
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
			instance,
			instanceClient,
			replicationFqdn: instance.replicationFqdn,
		})),
		fanOutAfterCanary: shouldFanOutSetConfiguration(allInstances),
	};
}

/** Rejects as soon as `signal` aborts, which a request waiting to be replayed after a gateway error does not. */
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
	return Promise.race([
		pending,
		new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
	]);
}

async function settingsFor(
	update: ConfigUpdate,
	{ instance, instanceClient }: RestartTarget,
	signal: AbortSignal,
): Promise<Settings> {
	// Ungated, so an instance central manager already reports as restarting fails here instead of stalling the save.
	const request = { instanceClient, skipRestartGate: true };
	if (typeof update === 'function') {
		const configuration = await untilAborted(readConfiguration({ ...request, signal }), signal);
		signal.throwIfAborted();
		return update(configuration, instance);
	}
	await getInstanceUserInfo(request);
	return update;
}

function describeFailedCheck({ instance }: RestartTarget, reason: unknown): string {
	const name = instance && (instance.name || instance.instanceFqdn || instance.id);
	return [name, describeError(reason).message].filter(excludeFalsy).join(': ');
}

export function useRollingConfigUpdate(
	{ onRestartedSuccessfully, restartOperation = 'restart_service', onRefused }: RollingConfigUpdateParams = {},
): RollingConfigUpdateResponse {
	const operationsParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const [isPending, setIsPending] = useState(false);
	const onConfigUpdate = useCallback(async (update: ConfigUpdate) => {
		setIsPending(true);

		let canceled = false;
		const cancellation = new AbortController();
		const toastConfig = {
			duration: 60_000,
			action: {
				label: 'Cancel',
				onClick: () => {
					canceled = true;
					cancellation.abort();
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

		const refuseToStart = (description: string) => {
			toast.error('Error', {
				id: toastId,
				description,
				duration: 10_000,
				action: {
					label: 'Dismiss',
					onClick: () => toast.dismiss(),
				},
			});
		};

		const refuseUnchecked = (failedChecks: readonly string[]) =>
			refuseToStart(
				`Checking the current configuration failed, so nothing was changed.\n${failedChecks.join('\n')}`,
			);

		let releaseCluster: (() => void) | undefined;
		try {
			let plan: RollingConfigUpdatePlan;
			try {
				plan = await planRollingConfigUpdate(operationsParams);
			} catch {
				refuseToStart("Could not load the cluster's instances, so no configuration was changed.");
				return;
			}
			const { allInstances, targets, fanOutAfterCanary } = plan;
			let justRead: Settings | undefined;
			if (typeof update === 'function' && !canceled) {
				const reads = await Promise.allSettled(
					targets.map(target => settingsFor(update, target, cancellation.signal)),
				);
				const failures = reads.flatMap((read, i) =>
					read.status === 'rejected' ? [describeFailedCheck(targets[i], read.reason)] : []
				);
				if (failures.length > 0 && !canceled) {
					refuseUnchecked(failures);
					return;
				}
				const [read] = reads;
				justRead = targets.length === 1 && read.status === 'fulfilled' ? read.value : undefined;
			}
			const takesDown = restartOperation === 'restart';
			if (takesDown && !canceled && operationsParams.entityType === 'cluster') {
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
			// Empty rather than unknown: without a fan-out, Studio wrote no node it does not list.
			let fanOutNodes: ReadonlySet<string> | undefined = new Set<string>();
			let instancesRestarted = 0;
			let instancesUnanswered = 0;
			let instancesFailed = 0;
			let instancesUntouched: number | undefined;
			let instancesStoppedOnNoVerdict = false;
			let writtenBeforeCancel = false;
			let anyWritten = false;
			const failedChecks: string[] = [];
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
					// Among several, each is read again: what it holds can change while the others are read and restarted.
					const settings = justRead ?? await settingsFor(update, targets[i], cancellation.signal);
					if (canceled) {
						break;
					}

					if (!replicationFqdn || !acknowledged.has(replicationFqdn.toLowerCase())) {
						writing = true;
						await setConfiguration({
							...settings,
							instanceClient,
						});
						writing = false;
						anyWritten = true;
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
					if (typeof update === 'function' && !writing && !restartSent) {
						if (canceled) {
							break;
						}
						const failedCheck = describeFailedCheck(targets[i], error);
						if (!anyWritten) {
							if (refusal) {
								onRefused?.(refusal);
							}
							refuseUnchecked([failedCheck, refusal && `Harper refused the change: ${refusal}`].filter(excludeFalsy));
							return;
						}
						failedChecks.push(failedCheck);
					}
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
						// Here any 4xx counts as a refusal, and so does a write the restart gate held back.
						anyWritten ||= unanswered || (errorStatus(error) ?? 0) >= 500;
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
				if (restarted && fanOutAfterCanary && typeof update !== 'function' && !fanOutAttempted && !canceled) {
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
						...update,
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
			const failedChecksNote = failedChecks.map(line => `\n${line}`).join('');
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
					description: `The config update was partially cancelled.${
						pendingNote ? ` ${pendingNote}` : ''
					}${failedChecksNote}${refusal ? `\nHarper refused the change: ${refusal}` : ''}`,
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
						+ failedChecksNote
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
			const queryKey = ['get_configuration', operationsParams.entityId];
			// The refresh would wait for a page's first read still on its way, which can hold what was there before the save.
			// Any other read stays: cancelling it would hand its caller the older answer, or none.
			await queryClient.cancelQueries({ queryKey, type: 'active', predicate: ({ state }) => state.data === undefined });
			void queryClient.invalidateQueries({ queryKey });
		}
	}, [operationsParams, onRestartedSuccessfully, onRefused, queryClient, restartOperation]);

	return {
		onConfigUpdate,
		isPending,
	};
}
