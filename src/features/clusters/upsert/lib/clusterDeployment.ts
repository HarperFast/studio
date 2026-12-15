import { regionFrozenPlanIds } from '@/config/constants';
import type { SchemaPlan } from '@/integrations/api/api.gen';
import type { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { sortByField } from '@/lib/arrays/sort/byField';
import { selectablePlansByTier } from './selectablePlans';

const HOSTED_TYPES = ['colocated', 'dedicated'];

export interface ClusterDeployment {
	/** What central manager compares: a cluster moves between the hosted types, and never to or from self-hosted. */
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

/**
 * The deployment types an existing cluster of the type may be saved on. A cluster whose plan freezes its regions
 * stays where it is: the other hosted type has regions of its own.
 */
export function reachableDeploymentTypes(deploymentType: string, regionSetFrozen = false): string[] {
	return HOSTED_TYPES.includes(deploymentType) && !regionSetFrozen ? HOSTED_TYPES : [deploymentType];
}

/** Central manager refuses a move to or from self-hosted; a label the catalogue lacks names no plan to move to. */
export function refusedDeploymentMove(
	current: ClusterDeployment | null,
	deploymentDescription: string,
	deploymentToPerformanceToPlan: Record<string, Record<string, Pick<SchemaPlan, 'deploymentType'>>>,
	regionSetFrozen = false,
): boolean {
	if (!current) { return false; }
	const target = deploymentTypeOf(deploymentDescription, deploymentToPerformanceToPlan);
	return !target || !reachableDeploymentTypes(current.deploymentType, regionSetFrozen).includes(target);
}

/**
 * Central manager's reading of a lower plan: by level within one hosting type, by price across them. It takes one
 * only when every instance's data fits, and charges the lower price from the next renewal.
 */
export function isSmallerPlan(
	currentPlans: readonly Pick<SchemaPlan, 'deploymentType' | 'planLevel' | 'priceUsd'>[] | undefined,
	plan: Pick<SchemaPlan, 'deploymentType' | 'planLevel' | 'priceUsd'> | undefined,
): boolean {
	if (!plan || !currentPlans?.length) { return false; }
	return currentPlans.some((current) =>
		current.deploymentType === plan.deploymentType
			? plan.planLevel < current.planLevel
			: (plan.priceUsd ?? 0) < (current.priceUsd ?? 0)
	);
}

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
