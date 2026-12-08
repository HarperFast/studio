import { apiClient } from '@/config/apiClient';
import { queryOptions } from '@tanstack/react-query';

export interface GetRegionLocationsParams {
	organizationId?: string;
	availableHosts?: boolean;
	/** With `availableHosts` and `organizationId`, a colocated plan: only regions with room for a new cluster on it. */
	planId?: string;
}

async function getRegionLocations({ organizationId, availableHosts, planId }: GetRegionLocationsParams = {}) {
	const { data } = await apiClient.get(`/Region/`, {
		params: {
			availableHosts,
			organizationId,
			planId,
		},
	});
	return data;
}

export function getRegionLocationsOptions({ organizationId, availableHosts, planId }: GetRegionLocationsParams = {}) {
	return queryOptions({
		queryKey: [organizationId, 'regionLocations', availableHosts, planId],
		queryFn: () => getRegionLocations({ organizationId, availableHosts, planId }),
		retry: false,
	});
}
