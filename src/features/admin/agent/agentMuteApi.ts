// Hand-typed: the generated SDK does not carry /Admin/ClusterAgentMute.
import { apiClient } from '@/config/apiClient';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

export interface ClusterAgentMute {
	clusterId: string;
	clusterName: string | null;
	organizationId: string | null;
	organizationName: string | null;
	muted: boolean;
	mutedBy: string | null;
	mutedAt: string | null;
	reason: string | null;
}

/** Central Manager refuses a longer reason with a 400. */
export const AGENT_MUTE_REASON_MAX = 500;

const BASE = '/Admin/ClusterAgentMute/';
const agentMuteQueryKey = ['fabric-admin', 'agent-mute'] as const;

export function agentMutedClustersQueryOptions() {
	return queryOptions({
		queryKey: [...agentMuteQueryKey, 'muted'],
		retry: false,
		meta: { reportsOwnFailure: true },
		queryFn: async () => {
			const { data } = await apiClient.get(BASE as '/Cluster/');
			return data as unknown as ClusterAgentMute[];
		},
	});
}

export function clusterAgentMuteQueryOptions(clusterId: string) {
	return queryOptions({
		queryKey: [...agentMuteQueryKey, 'cluster', clusterId],
		retry: false,
		meta: { reportsOwnFailure: true },
		queryFn: async () => {
			const { data } = await apiClient.get(`${BASE}${encodeURIComponent(clusterId)}` as '/Cluster/{id}');
			return data as unknown as ClusterAgentMute;
		},
	});
}

type SetAgentMute = { clusterId: string; muted: true; reason?: string } | { clusterId: string; muted: false };

export function useSetAgentMuteMutation() {
	const queryClient = useQueryClient();
	return useMutation({
		// Offline it fails at once rather than pausing with the dialog locked, then firing on reconnect.
		networkMode: 'always',
		mutationFn: async (body: SetAgentMute) => {
			const { data } = await apiClient.post(BASE as '/Cluster/', body);
			return data as unknown as ClusterAgentMute;
		},
		// Cancelled first, so a read sent before the write cannot answer for it; not awaited, so a hung
		// refetch never holds the dialog closed.
		onSettled: () => {
			void queryClient.cancelQueries({ queryKey: agentMuteQueryKey }).then(() =>
				queryClient.invalidateQueries({ queryKey: agentMuteQueryKey })
			);
		},
	});
}
