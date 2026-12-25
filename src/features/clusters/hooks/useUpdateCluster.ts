import { apiClient } from '@/config/apiClient';
import { SchemaCluster } from '@/integrations/api/api.gen';
import { ClusterUpsert } from '@/integrations/api/api.patch';
import { reportUnlessOffline } from '@/integrations/api/offlineError';
import { useMutation } from '@tanstack/react-query';

type EditRegionPlan =
	& Pick<SchemaCluster, 'id'>
	& Pick<ClusterUpsert, 'regionPlans' | 'skipGtmWait' | 'continueAsPaid' | 'grantId'>;
type EditVersion = Pick<SchemaCluster, 'id'> & Pick<ClusterUpsert, 'version' | 'skipGtmWait' | 'batchSize'>;
type EditResult = SchemaCluster & {
	continueAsPaid?: { requestedAt: string; startsAt: string; converted: boolean };
	workflowId?: string;
};

async function onEditClusterSubmit(
	clusterInfo: EditRegionPlan | EditVersion,
): Promise<EditResult> {
	const { id, ...changes } = clusterInfo;
	const { data } = await apiClient.put(
		`/Cluster/${id}` as '/Cluster/{id}',
		changes,
		{ timeout: 0 },
	);
	return data;
}

export function useEditClusterMutation() {
	return useMutation<EditResult, Error, EditRegionPlan | EditVersion>({
		mutationFn: (clusterInfo) => onEditClusterSubmit(clusterInfo),
		// ClusterForm shows the failure beside its submit button, so the fading toast is off. Reported
		// here rather than in the form's `onError`, which React Query skips once the form unmounts.
		meta: { skipGlobalErrorToast: true },
		onError: (error) => reportUnlessOffline(error),
	});
}
