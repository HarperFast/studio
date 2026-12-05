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
	deploymentToPerformanceToPlan: Record<string, Record<string, SchemaPlan>>,
): ClusterDeployment | null {
	const planId = cluster?.plans?.[0]?.planId;
	if (!planId) { return null; }
	const plans = Object.values(deploymentToPerformanceToPlan).flatMap((plansByTier) => Object.values(plansByTier));
	const ofType = (deploymentType: string): ClusterDeployment | null => {
		const labelled = plans.find((plan) => plan.id === planId && plan.deploymentType === deploymentType)
			?? selectablePlansOfType(deploymentType, deploymentToPerformanceToPlan)[0]
			?? plans.find((plan) => plan.deploymentType === deploymentType);
		return labelled?.deploymentDescription
			? { deploymentType, deploymentDescription: labelled.deploymentDescription }
			: null;
	};
	const deploymentType = cluster!.deploymentType ?? plans.find((plan) => plan.id === planId)?.deploymentType;
	if (deploymentType) { return ofType(deploymentType); }
	if (clusterIsSelfManaged(cluster as Cluster) || cluster!.plans!.every((plan) => !plan.regionId)) {
		return ofType('self-hosted');
	}
	return regionFrozenPlanIds.includes(planId) ? ofType('colocated') : null;
}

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

/**
 * Plans an existing cluster of the type may move onto, cheapest first. Looks across every label of the type: one
 * label may hold only a tier the cluster can't pick.
 */
export function selectablePlansOfType(
	deploymentType: string,
	deploymentToPerformanceToPlan: Record<string, Record<string, SchemaPlan>>,
	{ currentPlanId, selectedPerformance }: { currentPlanId?: string; selectedPerformance?: string } = {},
): SchemaPlan[] {
	return Object.values(deploymentToPerformanceToPlan)
		.flatMap((plansByTier) =>
			Object.values(
				selectablePlansByTier(plansByTier, { isExistingCluster: true, currentPlanId, selectedPerformance }),
			)
		)
		.filter((plan) => plan.deploymentType === deploymentType)
		.sort(sortByField('priceUsd'));
}
