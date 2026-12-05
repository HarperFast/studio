import { regionFrozenPlanIds } from '@/config/constants';
import type { SchemaPlan } from '@/integrations/api/api.gen';
import type { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';

/**
 * The deployment central manager holds an existing cluster to: it refuses a move to another one. Read from the
 * cluster, not the form, which may hold a restored draft or a default for a plan the catalogue no longer lists. Null
 * when the cluster can't tell, such as a hosted cluster on a retired plan other than the legacy free ones.
 */
export function clusterDeployment(
	cluster: Pick<Cluster, 'plans'> | undefined,
	planTypes: readonly Pick<SchemaPlan, 'id' | 'deploymentDescription'>[],
): string | null {
	const planId = cluster?.plans?.[0]?.planId;
	if (!planId) { return null; }
	const listed = planTypes.find((plan) => plan.id === planId)?.deploymentDescription;
	if (listed) { return listed; }
	if (clusterIsSelfManaged(cluster as Cluster) || cluster!.plans!.every((plan) => !plan.regionId)) {
		return 'Self-Hosted';
	}
	return regionFrozenPlanIds.includes(planId) ? 'Colocated' : null;
}
