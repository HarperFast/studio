import { isDeletedCluster } from '@/config/clusterStatuses';
import { regionFrozenPlanIds } from '@/config/constants';
import type { Cluster } from '@/integrations/api/api.patch';

/**
 * Whether another cluster of the organization holds its one free plan, as central manager counts it
 * (`validateFreePlanAcrossOrg`): a cluster being deleted or torn down no longer does, since the plan is freed when the
 * delete is admitted, but a `FAILED` cluster that was not torn down still does, as an update crash leaves its instances
 * serving. The form refuses what the server would.
 *
 * Central manager counts only a cluster's unrevoked trial grant, expired or not. Without the grant (an older central
 * manager) the plan stands in, and the catalogue hides a retired free plan such as level 0, so that counts unpriced.
 */
export function organizationUsesFreePlan(
	clusters: readonly Cluster[] | undefined,
	planTypes: readonly { id: string; priceUsd?: number }[] | undefined,
	exceptClusterId?: string,
): boolean {
	if (!planTypes) {
		return false;
	}
	for (const cluster of clusters ?? []) {
		if (cluster.id === exceptClusterId || isDeletedCluster(cluster)) {
			continue;
		}
		if (cluster.grant !== undefined) {
			if (cluster.grant?.source === 'trial' && cluster.grant.status !== 'REVOKED') { return true; }
			continue;
		}
		if (cluster.plans?.some((clusterPlan) => regionFrozenPlanIds.includes(clusterPlan.planId))) {
			return true;
		}
		for (const clusterPlan of cluster.plans ?? []) {
			const plan = planTypes.find((candidate) => candidate.id === clusterPlan.planId);
			if (plan?.priceUsd === 0 && !plan.id.startsWith('self-hosted')) {
				return true;
			}
		}
	}
	return false;
}
