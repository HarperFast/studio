import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { useOrganizationClusterInstancePermissions } from '@/hooks/usePermissions';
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

/** A version central manager knows is running; null while an upgrade is replacing it. */
function runningVersionSupported(instance: Instance): boolean {
	if (!supportsClusterInstanceUsage(instance.version)) {
		return false;
	}
	return instance.reportedVersion === undefined || supportsClusterInstanceUsage(instance.reportedVersion ?? undefined);
}

export function toInstanceUsage(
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
 * CPU and memory for every instance from one cluster-wide read (see `getClusterInstanceUsageQueryOptions`), not one
 * request per row. `enabled` is false when nothing should be asked at all: a self-managed cluster, a viewer central
 * manager would refuse (its operation proxy needs update permission), or any member on a Harper that would answer by
 * scanning a year of analytics.
 */
export function useClusterInstanceUsage(
	{ clusterId, instances, isSelfManaged }: {
		clusterId: string;
		instances: readonly Instance[];
		isSelfManaged: boolean;
	},
) {
	const { update: canManage } = useOrganizationClusterInstancePermissions();
	const enabled = !isSelfManaged && canManage;
	const everyNodeSupported = instances.length > 0 && instances.every(runningVersionSupported);
	const anyRunning = instances.some((instance) => instance.status === 'RUNNING');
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
		// React Query keeps the last good answer through a failure; past the retry, those figures would go stale unseen.
		if (isError) {
			return { kind: 'unavailable', reason: 'Couldn’t load usage' };
		}
		const measured = toInstanceUsage(instance, data);
		if (measured) {
			return measured;
		}
		if (instance.status !== 'RUNNING') {
			return { kind: 'unavailable', reason: 'Not running' };
		}
		if (isPending) {
			return { kind: 'loading' };
		}
		return { kind: 'unavailable', reason: `No samples in the last ${USAGE_WINDOW_MINUTES} minutes` };
	}, [data, everyNodeSupported, isError, isPending]);

	return useMemo(() => ({ visible: enabled, usageFor }), [enabled, usageFor]);
}
