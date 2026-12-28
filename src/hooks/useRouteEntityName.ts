import { isLocalStudio } from '@/config/constants';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useCallback } from 'react';

/** Reads the cluster record only if it has loaded, so it adds no request or re-render. */
export function useRouteEntityName(): (noun: 'cluster' | 'instance') => string {
	const { clusterId, instanceId }: { clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const queryClient = useQueryClient();
	return useCallback((noun) => {
		if (isLocalStudio) {
			return 'Harper';
		}
		const cluster = queryClient.getQueryData(getClusterInfoQueryOptions(clusterId).queryKey);
		const name = noun === 'cluster' ? cluster?.name : cluster?.instances?.find(({ id }) => id === instanceId)?.name;
		return name || `the ${noun}`;
	}, [clusterId, instanceId, queryClient]);
}
