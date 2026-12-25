// A restart that takes instances out of the load balancer first. Central manager admits, runs and reports it
// (`strategy: 'drained'`); this mirrors its admission rules and puts its states into words. See DESIGN.md.
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { listInstances, withInstanceNames } from '@/features/cluster/instanceNames';
import type { ClusterWorkflow } from '@/features/cluster/queries/clusterWorkflow';
import { maxBatchSize } from '@/features/cluster/updateBatchSize';
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { pluralize } from '@/lib/pluralize';

export const DRAINED_RESTART_WORKFLOW = 'DRAINED_CLUSTER_RESTART';

const RESTARTABLE_CLUSTER = ['RUNNING', 'PARTIAL'];
const RESTARTABLE_INSTANCE = ['RUNNING', 'FAILED', 'ERROR'];

const onRoute53 = (cluster: Cluster) => cluster.glbProvider === 'route53';
/** On Route53 a cluster is load balanced unless it opted out; on GTM only once it opted in. */
const isLoadBalanced = (cluster: Cluster) => onRoute53(cluster) ? cluster.enableGtm !== false : !!cluster.enableGtm;
const serves = (instance: Instance) => instance.status === 'RUNNING' && !instance.safeMode;
const liveInstances = (cluster: Cluster) =>
	(cluster.instances ?? []).filter((instance) => !deletedClusterStatuses.includes(instance.status ?? ''));
const idsOf = (instances: Instance[]) => instances.map((instance) => instance.id ?? '');

export function isDrainedRestart(cluster: Pick<Cluster, 'status' | 'restartStrategy'> | undefined): boolean {
	return cluster?.status === 'RESTARTING' && cluster.restartStrategy === 'drained';
}

/** Why central manager would refuse a drained restart of this cluster, or null when it should take one. */
export function drainedRestartRefusal(cluster: Cluster): string | null {
	if (cluster.workflowId || !RESTARTABLE_CLUSTER.includes(cluster.status ?? '')) {
		return 'Available once the change in progress on this cluster finishes.';
	}
	if (!isLoadBalanced(cluster)) {
		return 'This cluster has no load balancer to take instances out of.';
	}
	const live = liveInstances(cluster);
	if (live.length < 2) {
		return 'This cluster needs at least two instances, so another one can take the traffic.';
	}
	const stopped = live.filter((instance) => instance.status === 'STOPPED');
	if (stopped.length) {
		return `Available once every instance is started. Stopped now: ${listInstances(cluster, idsOf(stopped))}.`;
	}
	const busy = live.filter((instance) => !RESTARTABLE_INSTANCE.includes(instance.status ?? ''));
	if (busy.length) {
		return `Available once every instance is settled. Changing now: ${listInstances(cluster, idsOf(busy))}.`;
	}
	if (!live.some(serves)) {
		return 'None of its instances is running outside safe mode, so there is no traffic to move.';
	}
	return null;
}

/** Narrower than a version update's: an instance in safe mode doesn't count as serving here. */
export function maxDrainedBatchSize(cluster: Cluster): number {
	return maxBatchSize(cluster, serves);
}

/**
 * The least time it can take. Every live instance is in a group, serving or not, and each group waits for the load
 * balancer's answer to expire everywhere before anything in it restarts.
 */
export function drainedRestartEstimate(cluster: Cluster, batchSize: number): string {
	const instances = liveInstances(cluster).length;
	const groups = Math.ceil(instances / batchSize);
	const each = onRoute53(cluster) ? 4 : 6;
	const parts = batchSize === 1 ? `${groups} instances` : pluralize(groups, 'group', 'groups');
	return `At least ${
		describeMinutes(groups * each)
	}: ${parts}, each waiting ${each} minutes for traffic to move, plus the restarts.`;
}

function describeMinutes(minutes: number): string {
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return [hours && pluralize(hours, 'hour', 'hours'), rest && pluralize(rest, 'minute', 'minutes')]
		.filter(Boolean)
		.join(' ');
}

export interface DrainedRestartView {
	/** `unfinished`: it ended early, with everything back in the load balancer. */
	state: 'running' | 'stopping' | 'paused' | 'unfinished' | 'finished';
	title: string;
	detail: string;
	/** Groups back in the load balancer. */
	progress?: { finished: number; total: number };
}

/**
 * Where a drained restart is, from its workflow and the instances' own statuses. Without a workflow (not read yet, or
 * the read failed) it says what the statuses alone show. Null for a workflow of another type.
 */
export function describeDrainedRestart(
	workflow: ClusterWorkflow | null,
	cluster: Cluster | undefined,
): DrainedRestartView | null {
	if (workflow && workflow.type !== DRAINED_RESTART_WORKFLOW) { return null; }
	const progress = workflow?.batches;
	switch (workflow?.status) {
		case 'SUCCEEDED':
			return {
				state: 'finished',
				title: 'Restart finished',
				detail: 'Every instance restarted and is back in the load balancer.',
			};
		case 'UNDONE':
		case 'ABANDONED':
			return {
				state: 'unfinished',
				title: 'The last restart didn’t finish',
				detail: `${failure(workflow, cluster) ?? 'It stopped before every instance had restarted.'} `
					+ 'Every instance it took out is back in the load balancer.',
			};
		case 'PAUSED':
			return {
				state: 'paused',
				title: 'Restart paused',
				detail: `${
					workflow.pause?.reason === 'command'
						? 'Harper support paused it.'
						: failure(workflow, cluster) ?? 'One of its steps could not be confirmed.'
				} Only Harper support can continue it. Until then, instances may be out of the load balancer, and other `
					+ 'changes to this cluster wait.',
				progress,
			};
		case 'UNDOING':
			return {
				state: 'stopping',
				title: 'Stopping the restart',
				detail: 'No more instances will restart. Those it took out are going back into the load balancer.',
				progress,
			};
		default:
			return { state: 'running', title: 'Restart in progress', detail: activity(cluster), progress };
	}
}

function failure(workflow: ClusterWorkflow, cluster: Cluster | undefined): string | null {
	if (workflow.message) { return withInstanceNames(workflow.message, cluster); }
	const failed = workflow.failedInstanceIds;
	return failed.length ? `Not restarted: ${listInstances(cluster, failed)}.` : null;
}

function activity(cluster: Cluster | undefined): string {
	const inStatus = (status: string) =>
		idsOf((cluster?.instances ?? []).filter((instance) => instance.status === status));
	const restarting = inStatus('RESTARTING');
	const draining = inStatus('DRAINING');
	const now = [
		restarting.length && `Restarting ${listInstances(cluster, restarting)}.`,
		draining.length && `Waiting for traffic to leave ${listInstances(cluster, draining)}.`,
	].filter(Boolean);
	return now.length
		? now.join(' ')
		: 'Instances leave the load balancer before they restart, then go back into it.';
}
