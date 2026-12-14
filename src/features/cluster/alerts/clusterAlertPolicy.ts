import { apiClient } from '@/config/apiClient';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

/** What a status raises: nothing, a warning (a Time Sensitive notification) or a critical alert. */
export type PageType = 'off' | 'warning' | 'critical';

export interface LevelMapping {
	warning: PageType;
	error: PageType;
}

/** What a cluster's own reported status pages (central manager `/ClusterAlertPolicy/:clusterId`). */
export interface ClusterAlertPolicy {
	holdMinutes: number;
	/** The statuses the cluster's code reports with `logger.status()`. */
	application: LevelMapping;
	/** Harper's disk, memory and CPU health checks. */
	healthChecks: LevelMapping;
	/** Every serving instance's availability reading Unavailable. */
	drained: PageType;
}

export interface ClusterAlertPolicyView extends ClusterAlertPolicy {
	clusterId: string;
	organizationId: string;
	/** The cluster has no policy of its own and pages on Fabric's defaults. */
	isDefault: boolean;
	updatedBy: string | null;
	updatedAt: string | null;
}

export const HOLD_MINUTES = { min: 1, max: 60 } as const;

const policyPath = (clusterId: string) => `/ClusterAlertPolicy/${encodeURIComponent(clusterId)}`;

export const clusterAlertPolicyQueryKey = (clusterId: string) => ['clusterAlertPolicy', clusterId] as const;

export const clusterAlertPolicyQueryOptions = (clusterId: string) =>
	queryOptions({
		queryKey: clusterAlertPolicyQueryKey(clusterId),
		queryFn: async () => {
			const { data } = await apiClient.get(policyPath(clusterId) as any);
			return data as ClusterAlertPolicyView;
		},
	});

/** The policy as central manager takes it: every field, and nothing else. */
export function policyBody(
	{ holdMinutes, application, healthChecks, drained }: ClusterAlertPolicy,
): ClusterAlertPolicy {
	return {
		holdMinutes,
		application: { warning: application.warning, error: application.error },
		healthChecks: { warning: healthChecks.warning, error: healthChecks.error },
		drained,
	};
}

/** Sets the cluster's policy, or with `null` puts it back on the defaults; the cache takes the answer. */
export function useSaveClusterAlertPolicy(clusterId: string) {
	const queryClient = useQueryClient();
	return useMutation<ClusterAlertPolicyView, Error, ClusterAlertPolicy | null>({
		mutationFn: async (policy) => {
			const { data } = policy
				? await apiClient.put(policyPath(clusterId) as any, policyBody(policy))
				: await apiClient.delete(policyPath(clusterId) as any);
			return data as ClusterAlertPolicyView;
		},
		onSuccess: (saved) => queryClient.setQueryData(clusterAlertPolicyQueryKey(clusterId), saved),
	});
}
