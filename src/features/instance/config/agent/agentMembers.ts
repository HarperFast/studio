import { isOperationsProxyRefused, isStoppedOrTransitioning } from '@/components/ui/utils/badgeStatus';
import { getInstanceClientIdFromParams } from '@/config/useInstanceClient';
import type { Instance } from '@/integrations/api/api.patch';
import { AGENT_MIN_VERSION, AgentInstanceTarget, supportsAgent } from '@/integrations/api/instance/agent/agent';
import { getOperationsUrlForInstance } from '@/lib/urls/getOperationsUrlForInstance';

export interface AgentMember {
	id: string;
	label: string;
	version?: string;
	unavailable?: string;
	target: AgentInstanceTarget;
}

const GONE_STATUSES = new Set(['TERMINATING', 'TERMINATED', 'REMOVED']);

export function liveInstances(instances: readonly Instance[] | undefined): Instance[] {
	return (instances ?? []).filter(({ status }) => !GONE_STATUSES.has(status ?? ''));
}

export function anyMemberSupportsAgent(instances: readonly Instance[] | undefined): boolean {
	return liveInstances(instances).some(({ version }) => supportsAgent(version));
}

export function instanceLabel({ id, name, instanceFqdn }: Pick<Instance, 'id' | 'name' | 'instanceFqdn'>): string {
	return name || instanceFqdn || id;
}

function unavailableReason({ status, version }: Instance, operationsUrl: string | null): string | undefined {
	if (!operationsUrl) {
		return "This instance doesn't have an address yet.";
	}
	if (isOperationsProxyRefused(status)) {
		return isStoppedOrTransitioning(status)
			? "This instance isn't running. Its agent is back once it is."
			: "Fabric reports this instance as failed, so Studio can't reach it.";
	}
	// An unreported version is left to Harper, which refuses the operation by name.
	return version && !supportsAgent(version)
		? `This instance runs Harper ${version}. The agent needs Harper ${AGENT_MIN_VERSION} or later.`
		: undefined;
}

/** Whether an instance is known to be stopped, failed or gone. Without a list, nothing is known. */
export function isOutOfReach(members: AgentMember[], entityId: string): boolean {
	return members.length > 0 && !members.some(({ id, unavailable }) => id === entityId && !unavailable);
}

/** A cluster's instances in name order, each reached at its own address: the cluster's reaches whichever answers. */
export function agentMembers(instances: readonly Instance[] | undefined): AgentMember[] {
	return liveInstances(instances)
		.map((instance) => {
			const operationsUrl = getOperationsUrlForInstance(instance);
			const label = instanceLabel(instance);
			return {
				id: instance.id,
				label,
				version: instance.version || undefined,
				unavailable: unavailableReason(instance, operationsUrl),
				target: {
					...getInstanceClientIdFromParams({ instanceId: instance.id, operationsUrl, forceFabricConnect: true }),
					label,
				},
			};
		})
		.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}
