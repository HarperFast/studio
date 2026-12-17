import { apiClient } from '@/config/apiClient';
import { ClusterCreated, ClusterUpsert } from '@/integrations/api/api.patch';
import { errorHandler } from '@/react-query/queryClient';
import { useMutation } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';

async function onNewClusterSubmit(
	clusterInfo: ClusterUpsert,
): Promise<ClusterCreated> {
	const { data } = await apiClient.post(
		'/Cluster/',
		clusterInfo,
		{ timeout: 0 },
	);
	return data;
}

export function useCreateNewClusterMutation() {
	const formShowsFailure = useRef(true);
	useLayoutEffect(() => {
		formShowsFailure.current = true;
		return () => {
			formShowsFailure.current = false;
		};
	}, []);
	return useMutation<ClusterCreated, Error, ClusterUpsert>({
		mutationFn: (clusterInfo) => onNewClusterSubmit(clusterInfo),
		// ClusterForm shows a refusal beside its submit button. One that lands after the form has gone still gets the
		// global toast: this hook-level callback outlives the form, where React Query drops the form's own.
		meta: { skipGlobalErrorToast: true },
		onError: (error) => formShowsFailure.current ? console.error(error) : errorHandler(error),
	});
}
