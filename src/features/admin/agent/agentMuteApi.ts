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
const mutedListKey = [...agentMuteQueryKey, 'muted'] as const;
/** Every write shares it, so a control can stand down while any write to a mute is in flight. */
export const setAgentMuteMutationKey = [...agentMuteQueryKey, 'set'] as const;

export function agentMutedClustersQueryOptions() {
	return queryOptions({
		queryKey: mutedListKey,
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
		mutationKey: setAgentMuteMutationKey,
		// Offline it fails at once rather than pausing with the dialog locked, then firing on reconnect.
		networkMode: 'always',
		mutationFn: async (body: SetAgentMute) => {
			const { data } = await apiClient.post(BASE as '/Cluster/', body);
			return data as unknown as ClusterAgentMute;
		},
		// The answer shows at once; the list is then re-read to confirm it. Reads already in flight are
		// cancelled so one sent before the write cannot stand in for that re-read, and nothing here is
		// awaited, so a hung re-read cannot keep the write pending.
		onSuccess: (row) => {
			queryClient.setQueryData(clusterAgentMuteQueryOptions(row.clusterId).queryKey, row);
			queryClient.setQueryData<ClusterAgentMute[]>(mutedListKey, (rows) => {
				const others = (rows ?? []).filter((other) => other.clusterId !== row.clusterId);
				return row.muted ? [row, ...others] : others;
			});
		},
		onSettled: (_row, error) => {
			const queryKey = error ? agentMuteQueryKey : mutedListKey;
			void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }));
		},
	});
}
