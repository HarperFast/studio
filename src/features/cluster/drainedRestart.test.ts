import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import {
	describeDrainedRestart,
	DRAINED_RESTART_WORKFLOW,
	drainedRestartEstimate,
	drainedRestartRefusal,
	isDrainedRestart,
	maxDrainedBatchSize,
} from './drainedRestart';
import type { ClusterWorkflow } from './queries/clusterWorkflow';
import { maxUpdateBatchSize } from './updateBatchSize';

const NAMES = ['atlas', 'birch', 'cedar', 'delta', 'ember', 'fjord'];

function cluster(statuses: string[], extra: Partial<Cluster> = {}, instances: Partial<Instance>[] = []): Cluster {
	return {
		id: 'clu-1',
		status: 'RUNNING',
		enableGtm: true,
		instances: statuses.map((status, index) => ({
			id: `ins-${index}`,
			name: NAMES[index],
			status,
			...instances[index],
		})),
		...extra,
	} as Cluster;
}
const running = (count: number) => Array<string>(count).fill('RUNNING');
const workflow = (extra: Partial<ClusterWorkflow>): ClusterWorkflow => ({
	id: 'wf-1',
	type: DRAINED_RESTART_WORKFLOW,
	status: 'RUNNING',
	failedInstanceIds: [],
	...extra,
});

const described = (row: ClusterWorkflow | null, state: Cluster | undefined, held = false) =>
	describeDrainedRestart(row, state, held);

describe(drainedRestartRefusal, () => {
	it('allows what central manager admits', () => {
		expect(drainedRestartRefusal(cluster(running(3)))).toBeNull();
		expect(drainedRestartRefusal(cluster(['RUNNING', 'FAILED', 'ERROR'], { status: 'PARTIAL' }))).toBeNull();
		expect(drainedRestartRefusal(cluster(['RUNNING', 'RUNNING', 'TERMINATED', 'TERMINATING', 'REMOVED']))).toBeNull();
	});

	it('needs a load balancer, which Route53 has unless turned off and GTM only when turned on', () => {
		const none = 'This cluster has no load balancer to take instances out of.';
		expect(drainedRestartRefusal(cluster(running(3), { enableGtm: false }))).toBe(none);
		expect(drainedRestartRefusal(cluster(running(3), { enableGtm: undefined }))).toBe(none);
		expect(drainedRestartRefusal(cluster(running(3), { enableGtm: undefined, glbProvider: 'route53' }))).toBeNull();
		expect(drainedRestartRefusal(cluster(running(3), { enableGtm: false, glbProvider: 'route53' }))).toBe(none);
	});

	it('needs two live instances, one of them running outside safe mode', () => {
		expect(drainedRestartRefusal(cluster(['RUNNING', 'TERMINATED']))).toMatch(/at least two instances/);
		expect(drainedRestartRefusal(cluster(['FAILED', 'ERROR'], { status: 'PARTIAL' }))).toMatch(
			/running outside safe mode/,
		);
		expect(drainedRestartRefusal(cluster(running(2), {}, [{ safeMode: true }, { safeMode: true }])))
			.toMatch(/running outside safe mode/);
		expect(drainedRestartRefusal(cluster(running(2), {}, [{ safeMode: true }]))).toBeNull();
	});

	it('names what is under maintenance, whose status can still read RUNNING', () => {
		for (const drainPhase of ['applying', 'applied', 'releasing']) {
			expect(drainedRestartRefusal(cluster(running(3), {}, [{}, { drainPhase }])))
				.toBe('Maintenance is under way on birch. This cluster can’t be restarted until it ends.');
		}
		expect(drainedRestartRefusal(cluster(['RUNNING', 'RUNNING', 'DRAINING'], {}, [{}, {}, { drainPhase: 'applied' }])))
			.toMatch(/^Maintenance is under way on cedar/);
		expect(drainedRestartRefusal(cluster(running(3), {}, [{ drainPhase: null }]))).toBeNull();
	});

	it('names what is stopped, and what is mid-change', () => {
		expect(drainedRestartRefusal(cluster(['RUNNING', 'STOPPED', 'STOPPED'])))
			.toBe('Available once every instance is started. Stopped now: birch and cedar.');
		for (const status of ['DRAINING', 'UPDATING', 'CLONING', 'STARTING']) {
			expect(drainedRestartRefusal(cluster(['RUNNING', 'RUNNING', status])))
				.toBe('Available once every instance is settled. Changing now: cedar.');
		}
	});

	it('waits for a change that holds the cluster', () => {
		for (const extra of [{ workflowId: 'wf-1' }, { status: 'UPDATING' }, { status: 'STOPPED' }] as Partial<Cluster>[]) {
			expect(drainedRestartRefusal(cluster(running(3), extra)))
				.toBe('Available once this cluster is running and nothing is changing it.');
		}
	});
});

describe(maxDrainedBatchSize, () => {
	it('is half the instances running outside safe mode, where a version update counts those too', () => {
		const one = cluster(running(6), {}, [{ safeMode: true }]);
		expect(maxDrainedBatchSize(cluster(running(6)))).toBe(3);
		expect(maxDrainedBatchSize(one)).toBe(2);
		expect(maxUpdateBatchSize(one)).toBe(3);
	});

	it('is one on a sharded cluster', () => {
		expect(maxDrainedBatchSize(cluster(running(6), { sharding: { shards: 3, minOwners: 2 } }))).toBe(1);
		expect(maxDrainedBatchSize(cluster(running(6), {}, [{ shard: 0 }]))).toBe(1);
	});
});

describe(drainedRestartEstimate, () => {
	it('waits 6 minutes a group on GTM and 4 on Route53', () => {
		expect(drainedRestartEstimate(cluster(running(3)), 1))
			.toBe('At least 18 minutes: 3 instances, each waiting 6 minutes for traffic to move, plus the restarts.');
		expect(drainedRestartEstimate(cluster(running(3), { glbProvider: 'route53' }), 1)).toMatch(/^At least 12 minutes/);
	});

	it('follows the batch size, and passes an hour in hours', () => {
		expect(drainedRestartEstimate(cluster(running(6)), 2)).toMatch(/^At least 18 minutes: 3 groups/);
		expect(drainedRestartEstimate(cluster(running(5)), 2)).toMatch(/^At least 18 minutes: 3 groups/);
		expect(drainedRestartEstimate(cluster(running(12)), 1)).toMatch(/^At least 1 hour 12 minutes: 12 instances/);
		expect(drainedRestartEstimate(cluster(running(10)), 1)).toMatch(/^At least 1 hour: 10 instances/);
	});

	it('counts every live instance, serving or not', () => {
		expect(drainedRestartEstimate(cluster(['RUNNING', 'RUNNING', 'FAILED', 'TERMINATED']), 1)).toMatch(/3 instances/);
	});
});

describe(isDrainedRestart, () => {
	it('is a restart in progress that takes instances out of the load balancer', () => {
		expect(isDrainedRestart({ status: 'RESTARTING', restartStrategy: 'drained' })).toBe(true);
		expect(isDrainedRestart({ status: 'RESTARTING', restartStrategy: 'rolling' })).toBe(false);
		expect(isDrainedRestart({ status: 'PARTIAL', restartStrategy: 'drained' })).toBe(false);
		expect(isDrainedRestart(undefined)).toBe(false);
	});
});

describe(describeDrainedRestart, () => {
	it('says what the instances out of the load balancer are doing', () => {
		const at = (statuses: string[]) => described(workflow({ batches: { total: 3, finished: 1 } }), cluster(statuses));
		expect(at(['DRAINING', 'DRAINING', 'RUNNING'])).toMatchObject({
			state: 'running',
			detail: 'Waiting for traffic to leave atlas and birch.',
			progress: { total: 3, finished: 1 },
		});
		expect(at(['RESTARTING', 'DRAINING', 'RUNNING'])?.detail)
			.toBe('Restarting atlas. Waiting for traffic to leave birch.');
		expect(at(running(3))?.detail).toMatch(/leave the load balancer before they restart/);
		expect(at(Array<string>(4).fill('DRAINING'))?.detail).toBe('Waiting for traffic to leave 4 instances.');
	});

	it('says as much without a workflow, or without the instances', () => {
		expect(described(null, cluster(['DRAINING']))).toMatchObject({
			state: 'running',
			detail: 'Waiting for traffic to leave atlas.',
			progress: undefined,
		});
		expect(described(null, undefined)?.state).toBe('running');
	});

	it('leaves another workflow’s row alone', () => {
		expect(described(workflow({ type: 'SCALE_CLUSTER', status: 'UNDONE' }), undefined)).toBeNull();
	});

	it.each(['UNDONE', 'ABANDONED'])(
		'says why one that ended %s stopped, by instance name, and counts nothing',
		(status) => {
			expect(described(
				workflow({
					status,
					failedInstanceIds: ['ins-0'],
					message: 'Instance ins-0 did not finish the restart.',
					// Leaves out the group put back because of the stop, whose instances may have restarted.
					batches: { total: 3, finished: 1 },
				}),
				cluster(running(3)),
			)).toEqual({
				state: 'unfinished',
				title: 'The last restart didn’t finish',
				detail:
					'Instance atlas did not finish the restart. Every instance that is running is back in the load balancer.',
			});
		},
	);

	it('names the failed instances when central manager sends no sentence', () => {
		expect(
			described(workflow({ status: 'UNDONE', failedInstanceIds: ['ins-0', 'ins-1'] }), cluster(running(3)))
				?.detail,
		).toMatch(/^Not restarted: atlas and birch\./);
		expect(described(workflow({ status: 'UNDONE' }), undefined)?.detail).toMatch(/^It stopped before/);
	});

	it('tells a pause by Harper support from one a failure caused', () => {
		const paused = (reason: string) => described(workflow({ status: 'PAUSED', pause: { reason } }), undefined)?.detail;
		expect(paused('command')).toMatch(/^Harper support paused it\. Only Harper support can continue it/);
		expect(paused('unknown')).toMatch(/^One of its steps could not be confirmed\. Only Harper support/);
	});

	it('still reads as running once ended, until the cluster is let go', () => {
		for (const status of ['SUCCEEDED', 'UNDONE', 'ABANDONED']) {
			const row = workflow({ status, batches: { total: 3, finished: 3 } });
			expect(described(row, undefined, true)).toMatchObject({ state: 'running', progress: { finished: 3, total: 3 } });
			expect(described(row, undefined)?.state).not.toBe('running');
		}
		expect(described(workflow({ type: 'SCALE_CLUSTER', status: 'SUCCEEDED' }), undefined, true)).toBeNull();
	});

	it('tells stopping and finished apart from running', () => {
		expect(described(workflow({ status: 'UNDOING' }), undefined)).toMatchObject({
			state: 'stopping',
			detail: 'No more instances will restart. Those still running are going back into the load balancer.',
		});
		expect(described(workflow({ status: 'SUCCEEDED' }), undefined)?.state).toBe('finished');
	});
});
