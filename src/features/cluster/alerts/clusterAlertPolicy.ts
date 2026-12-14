import { apiClient } from '@/config/apiClient';
import { errorStatus } from '@/lib/errorStatus';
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
	healthChecks: LevelMapping;
	/** What every serving instance's availability reading Unavailable raises. */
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

const policyQueryKey = (clusterId: string) => ['clusterAlertPolicy', clusterId] as const;

export const clusterAlertPolicyQueryOptions = (clusterId: string) =>
	queryOptions({
		queryKey: policyQueryKey(clusterId),
		queryFn: async () => {
			const { data } = await apiClient.get(policyPath(clusterId) as any);
			return data as ClusterAlertPolicyView;
		},
		// Central manager answers 404 for a cluster the caller cannot view: asking again changes nothing.
		retry: (failures, error) => {
			const status = errorStatus(error);
			return !(status !== undefined && status >= 400 && status < 500) && failures < 3;
		},
		// The page shows a failed read in place of the form.
		meta: { reportsOwnFailure: true },
	});

/** Central manager's PUT takes these fields, every one of them, and nothing else. */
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

export const samePolicy = (a: ClusterAlertPolicy, b: ClusterAlertPolicy) =>
	a.holdMinutes === b.holdMinutes
	&& a.application.warning === b.application.warning
	&& a.application.error === b.application.error
	&& a.healthChecks.warning === b.healthChecks.warning
	&& a.healthChecks.error === b.healthChecks.error
	&& a.drained === b.drained;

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
		// The card shows the refusal beside the form.
		meta: { skipGlobalErrorToast: true },
		onError: (error) => console.error(error),
		onSuccess: async (saved) => {
			// A read sent before the save would otherwise land after it and put the old policy back.
			await queryClient.cancelQueries({ queryKey: policyQueryKey(clusterId), exact: true });
			queryClient.setQueryData(policyQueryKey(clusterId), saved);
		},
	});
}
