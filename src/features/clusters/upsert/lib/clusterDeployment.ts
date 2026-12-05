import { regionFrozenPlanIds } from '@/config/constants';
import type { SchemaPlan } from '@/integrations/api/api.gen';
import type { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { sortByField } from '@/lib/arrays/sort/byField';
import { selectablePlansByTier } from './selectablePlans';

export interface ClusterDeployment {
	/** What central manager compares: it refuses a move to another type. */
	deploymentType: string;
	/** The catalogue label the picker groups plans by; one type may carry several. */
	deploymentDescription: string;
}

/**
 * The deployment central manager holds an existing cluster to. Read from the cluster, not the form, which may hold a
 * restored draft or a default for a plan the catalogue no longer lists. Null when the cluster can't tell, or the
 * catalogue offers no plan of its deployment.
 */
export function clusterDeployment(
	cluster: Pick<Cluster, 'plans' | 'deploymentType'> | undefined,
	planTypes: readonly Pick<SchemaPlan, 'id' | 'deploymentDescription' | 'deploymentType'>[],
): ClusterDeployment | null {
	const planId = cluster?.plans?.[0]?.planId;
	if (!planId) { return null; }
	const ofType = (deploymentType: string): ClusterDeployment | null => {
		const listed = planTypes.find((plan) => plan.id === planId && plan.deploymentType === deploymentType)
			?? planTypes.find((plan) => plan.deploymentType === deploymentType);
		return listed?.deploymentDescription
			? { deploymentType, deploymentDescription: listed.deploymentDescription }
			: null;
	};
	const deploymentType = cluster!.deploymentType ?? planTypes.find((plan) => plan.id === planId)?.deploymentType;
	if (deploymentType) { return ofType(deploymentType); }
	if (clusterIsSelfManaged(cluster as Cluster) || cluster!.plans!.every((plan) => !plan.regionId)) {
		return ofType('self-hosted');
	}
	return regionFrozenPlanIds.includes(planId) ? ofType('colocated') : null;
}

/** Whether picking this catalogue label moves the cluster off the deployment type central manager holds it to. */
export function movesDeployment(
	current: ClusterDeployment | null,
	deploymentDescription: string,
	deploymentToPerformanceToPlan: Record<string, Record<string, Pick<SchemaPlan, 'deploymentType'>>>,
): boolean {
	if (!current) { return false; }
	return deploymentTypeOf(deploymentDescription, deploymentToPerformanceToPlan) !== current.deploymentType;
}

/** Undefined for a label the catalogue doesn't list. */
export function deploymentTypeOf(
	deploymentDescription: string,
	deploymentToPerformanceToPlan: Record<string, Record<string, Pick<SchemaPlan, 'deploymentType'>>>,
): string | undefined {
	return Object.values(deploymentToPerformanceToPlan[deploymentDescription] ?? {})[0]?.deploymentType;
}

/** Looks across every label of the type: a retired plan's own label may hold only a tier it can't move onto. */
export function cheapestSelectablePlanOfType(
	deploymentType: string,
	deploymentToPerformanceToPlan: Record<string, Record<string, SchemaPlan>>,
): SchemaPlan | undefined {
	return Object.values(deploymentToPerformanceToPlan)
		.flatMap((plansByTier) => Object.values(selectablePlansByTier(plansByTier, { isExistingCluster: true })))
		.filter((plan) => plan.deploymentType === deploymentType)
		.sort(sortByField('priceUsd'))[0];
}
