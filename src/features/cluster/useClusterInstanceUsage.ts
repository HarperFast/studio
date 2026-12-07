import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { Instance } from '@/integrations/api/api.patch';
import {
	ClusterInstanceUsage,
	getClusterInstanceUsageQueryOptions,
	supportsClusterInstanceUsage,
	USAGE_WINDOW_MS,
} from '@/integrations/api/instance/status/getClusterInstanceUsage';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

const BYTES_PER_MIB = 1024 * 1024;

/** Undefined where the table shows allotments only. */
export type InstanceUsage =
	| {
		kind: 'measured';
		cpuCoresUsed?: number;
		/** Of the cores the instance's plan gives it. Can pass 100 while the instance bursts. */
		cpuPercent?: number;
		rssBytes?: number;
		memoryPercent?: number;
	}
	| { kind: 'loading' }
	| { kind: 'unavailable'; reason: string };

export const USAGE_WINDOW_MINUTES = USAGE_WINDOW_MS / 60_000;

/** A TERMINATING member still runs Harper, so the fan-out still reaches it. */
const goneStatuses = new Set(['TERMINATED', 'REMOVED']);

/** `reportedVersion` is null while an upgrade replaces Harper; an absent one is unknown. Both fail closed. */
function runningVersionSupported(instance: Instance): boolean {
	return supportsClusterInstanceUsage(instance.version)
		&& supportsClusterInstanceUsage(instance.reportedVersion ?? undefined);
}

function toInstanceUsage(
	instance: Instance,
	usage: ClusterInstanceUsage | undefined,
): Extract<InstanceUsage, { kind: 'measured' }> | undefined {
	const node = instance.replicationFqdn ? usage?.[instance.replicationFqdn] : undefined;
	if (!node) {
		return undefined;
	}
	const { cpuCoresUsed, rssBytes } = node;
	return {
		kind: 'measured',
		cpuCoresUsed,
		cpuPercent: cpuCoresUsed !== undefined && instance.cpuCores ? (cpuCoresUsed / instance.cpuCores) * 100 : undefined,
		rssBytes,
		memoryPercent: rssBytes !== undefined && instance.memoryMb
			? (rssBytes / (instance.memoryMb * BYTES_PER_MIB)) * 100
			: undefined,
	};
}

/**
 * `members` is every instance the cluster has, not just the rows on screen: the read fans out to all of them. It is
 * not asked for at all on a self-managed cluster, or by a viewer central manager would refuse (its operation proxy
 * needs update permission on the cluster).
 */
export function useClusterInstanceUsage(
	{ clusterId, members, isSelfManaged }: {
		clusterId: string;
		members: readonly Instance[];
		isSelfManaged: boolean;
	},
) {
	const { update: canManage } = useOrganizationClusterPermissions();
	const enabled = !isSelfManaged && canManage;
	const reachable = members.filter((instance) => !instance.status || !goneStatuses.has(instance.status));
	// Stopped members count too: one can start inside a poll interval and would then answer by scanning its history.
	const everyNodeSupported = reachable.length > 0 && reachable.every(runningVersionSupported);
	const anyRunning = reachable.some((instance) => instance.status === 'RUNNING');
	const instanceParams = useInstanceClientIdParams({ clusterId, forceFabricConnect: true });
	const { data, isError, isPending } = useQuery(
		getClusterInstanceUsageQueryOptions(instanceParams, enabled && everyNodeSupported && anyRunning),
	);

	const usageFor = useCallback((instance: Instance): InstanceUsage => {
		if (!everyNodeSupported) {
			return { kind: 'unavailable', reason: 'Needs Harper 5.1.20 or later on every instance' };
		}
		if (instance.useSharedProcess) {
			return { kind: 'unavailable', reason: 'Runs in a shared process, so its usage can’t be told apart' };
		}
		// Ahead of the reading: React Query keeps the last answer, which would show a stopped instance still busy.
		if (instance.status !== 'RUNNING') {
			return { kind: 'unavailable', reason: 'Not running' };
		}
		// Same reason: past the retry, the last good figures would go stale unseen.
		if (isError) {
			return { kind: 'unavailable', reason: 'Couldn’t load usage' };
		}
		const measured = toInstanceUsage(instance, data);
		if (measured) {
			return measured;
		}
		if (isPending) {
			return { kind: 'loading' };
		}
		return { kind: 'unavailable', reason: `No samples in the last ${USAGE_WINDOW_MINUTES} minutes` };
	}, [data, everyNodeSupported, isError, isPending]);

	return useMemo(() => ({ visible: enabled, usageFor }), [enabled, usageFor]);
}
