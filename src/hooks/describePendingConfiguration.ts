import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { Instance } from '@/integrations/api/api.patch';

export const MAY_BE_PENDING =
	'Instances that were not restarted may already have the new configuration saved, and will apply it the next time they restart.';
export const MAY_BE_PENDING_BESIDE_REFUSAL =
	'Instances that were not restarted and did not refuse the change may already have the new configuration saved, and will apply it the next time they restart.';

export interface PendingConfigurationParams {
	allInstances: ReadonlyArray<Pick<Instance, 'id' | 'status' | 'replicationFqdn'>>;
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
 * refused it. `DESIGN.md` says which members count.
 */
export function describePendingConfiguration(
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
