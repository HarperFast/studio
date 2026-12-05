import { regionFrozenPlanIds } from '@/config/constants';
import type { SchemaPlan } from '@/integrations/api/api.gen';
import type { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';

/**
 * The deployment central manager holds an existing cluster to: it refuses a move to another one. Read from the
 * cluster, not the form, which may hold a restored draft or a default for a plan the catalogue no longer lists. Null
 * when the cluster can't tell, such as a hosted cluster on a retired plan from a central manager that doesn't say.
 */
export function clusterDeployment(
	cluster: Pick<Cluster, 'plans' | 'deploymentType'> | undefined,
	planTypes: readonly Pick<SchemaPlan, 'id' | 'deploymentDescription' | 'deploymentType'>[],
): string | null {
	const planId = cluster?.plans?.[0]?.planId;
	if (!planId) { return null; }
	const describe = (type: string) => planTypes.find((plan) => plan.deploymentType === type)?.deploymentDescription;
	const reported = cluster!.deploymentType && describe(cluster!.deploymentType);
	if (reported) { return reported; }
	const listed = planTypes.find((plan) => plan.id === planId)?.deploymentDescription;
	if (listed) { return listed; }
	if (clusterIsSelfManaged(cluster as Cluster) || cluster!.plans!.every((plan) => !plan.regionId)) {
		return describe('self-hosted') ?? 'Self-Hosted';
	}
	return regionFrozenPlanIds.includes(planId) ? describe('colocated') ?? 'Colocated' : null;
}
