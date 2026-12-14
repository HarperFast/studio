// Central manager's staff-only `/Admin/ClusterAlertMute` endpoint (HarperFast/central-manager#1426), hand-typed: the
// generated SDK does not carry these paths, so URLs are cast as elsewhere. The endpoint enforces every permission.
import { apiClient } from '@/config/apiClient';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

export interface ClusterAlertMute {
	clusterId: string;
	clusterName: string | null;
	clusterStatus: string | null;
	organizationId: string | null;
	organizationName: string | null;
	muted: boolean;
	mutedBy: string | null;
	mutedAt: string | null;
}

const BASE = '/Admin/ClusterAlertMute/';
const alertMuteQueryKey = ['fabric-admin', 'alert-mute'] as const;

export function mutedClustersQueryOptions() {
	return queryOptions({
		queryKey: [...alertMuteQueryKey, 'muted'],
		queryFn: async () => {
			const { data } = await apiClient.get(BASE as '/Cluster/');
			return data as unknown as ClusterAlertMute[];
		},
	});
}

export function clusterAlertMuteQueryOptions(clusterId: string) {
	return queryOptions({
		queryKey: [...alertMuteQueryKey, 'cluster', clusterId],
		queryFn: async () => {
			const { data } = await apiClient.get(`${BASE}${encodeURIComponent(clusterId)}` as '/Cluster/{id}');
			return data as unknown as ClusterAlertMute;
		},
	});
}

/** Failures toast through the global MutationCache handler; every settle refetches. */
export function useSetAlertMuteMutation() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (body: { clusterId: string; muted: boolean }) => {
			const { data } = await apiClient.post(BASE as '/Cluster/', body);
			return data as unknown as ClusterAlertMute;
		},
		onSettled: () => queryClient.invalidateQueries({ queryKey: alertMuteQueryKey }),
	});
}
