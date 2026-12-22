import { apiClient } from '@/config/apiClient';
import {
	TERMINATE_CLUSTERS_FIRST,
	UNTIL_CLUSTERS_TERMINATED,
} from '@/features/organizations/lib/organizationDeleteBlockers';
import { errorText } from '@/lib/errorText';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';

// Central manager's refusal (`Organization.delete`) carries no machine-readable code, so its sentence is the contract.
const HAS_CLUSTERS = /^Cannot delete organization with active clusters\b/;

export class OrganizationHasClustersError extends Error {
	constructor(options?: ErrorOptions) {
		super(`${TERMINATE_CLUSTERS_FIRST}. ${UNTIL_CLUSTERS_TERMINATED}`, options);
		this.name = 'OrganizationHasClustersError';
	}
}

function refusedForClusters(error: unknown): boolean {
	if (!(error instanceof AxiosError) || error.response?.status !== 403) { return false; }
	const data: unknown = error.response.data;
	if (typeof data === 'string') { return HAS_CLUSTERS.test(data); }
	if (!data || typeof data !== 'object') { return false; }
	const body = data as Record<string, unknown>;
	return [body.title, body.detail, body.error, body.message].some((field) => HAS_CLUSTERS.test(errorText(field) ?? ''));
}

export async function onDeleteOrganization(orgId: string) {
	try {
		const { data } = await apiClient.delete(`/Organization/${orgId}` as '/Organization/{id}');
		return data;
	} catch (error) {
		throw refusedForClusters(error) ? new OrganizationHasClustersError({ cause: error }) : error;
	}
}

export function useDeleteOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (orgId: string) => onDeleteOrganization(orgId),
		onSuccess: (_data, orgId) => {
			// Invalidating would keep the deleted org's cached record, and the org route's
			// `ensureQueryData` serves cached data without a request: navigating back to it would
			// render the deleted org and then 403 on the mount refetch. Dropping it makes the route
			// ask the server instead.
			queryClient.removeQueries({ queryKey: [orgId] });
			void queryClient.invalidateQueries({ queryKey: [] });
		},
	});
}
