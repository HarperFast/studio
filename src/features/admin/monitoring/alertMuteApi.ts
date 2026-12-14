// Hand-typed: the generated SDK does not carry /Admin/ClusterAlertMute.
import { apiClient } from '@/config/apiClient';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

export interface ClusterAlertMute {
	clusterId: string;
	clusterName: string | null;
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

export function useSetAlertMuteMutation() {
	const queryClient = useQueryClient();
	return useMutation({
		// Offline it fails at once rather than pausing with the dialog locked, then firing on reconnect.
		networkMode: 'always',
		mutationFn: async (body: { clusterId: string; muted: boolean }) => {
			const { data } = await apiClient.post(BASE as '/Cluster/', body);
			return data as unknown as ClusterAlertMute;
		},
		onSuccess: (state) => queryClient.setQueryData(clusterAlertMuteQueryOptions(state.clusterId).queryKey, state),
		onSettled: () => queryClient.invalidateQueries({ queryKey: alertMuteQueryKey }),
	});
}
