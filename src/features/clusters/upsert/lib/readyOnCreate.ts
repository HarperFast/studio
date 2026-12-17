import { activeClusterStatuses } from '@/config/clusterStatuses';
import { ClusterCreated } from '@/integrations/api/api.patch';

/**
 * Either signal may come on its own: `claimed`, or the cluster's own `status` and `resetPassword`. A central manager
 * that predates clusters built ahead of time sends neither, so never matches.
 */
export function readyOnCreate(created: ClusterCreated | undefined): created is ClusterCreated & { fqdn: string } {
	if (!created?.fqdn || created.workflowId) {
		return false;
	}
	const active = !!created.status && activeClusterStatuses.includes(created.status);
	if (created.claimed === true) {
		return active || created.status === undefined;
	}
	return active && created.resetPassword === true;
}
