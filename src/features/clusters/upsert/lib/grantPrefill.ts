import { SchemaPlan } from '@/integrations/api/api.gen';
import { ClusterGrant, GrantShapeEntry } from '@/integrations/api/api.patch';
import { UpsertClusterSchemaType } from '../upsertClusterSchema';

export interface GrantPrefill {
	deploymentDescription: string;
	performanceDescription: string;
	regionPlans: UpsertClusterSchemaType['regionPlans'];
	/** Plans the shape also names that a one-plan form cannot show alongside the first. */
	otherPlanIds: string[];
	/** How many instances a self-hosted shape covers: the claim needs exactly that many. Null when hosted. */
	instanceCount: number | null;
}

/**
 * What a comp's shape dictates for the cluster form. The form shows one plan for every region, so
 * the shape's first plan sets deployment and performance and its regions become the rows; any
 * other plan in the shape is reported rather than dropped. The request itself is built from the
 * shape verbatim (see plansFromShape), so the pickers are display and the lock is what matters.
 * A row is the shape's region id as given, even one the plan cannot be placed in today: the picker
 * reports a region it cannot offer rather than keep whatever the previous grant left in the rows.
 * Null for a grant without a shape (a trial, which scopes by allow-lists and needs no lock) or
 * one whose plan the catalogue does not know.
 */
export function prefillFromGrant(
	grant: Pick<ClusterGrant, 'shape'> | null | undefined,
	planTypes: SchemaPlan[] | undefined,
): GrantPrefill | null {
	const shape = grant?.shape ?? [];
	if (shape.length === 0) { return null; }
	const plan = planTypes?.find((candidate) => candidate.id === shape[0].planId);
	if (!plan?.deploymentDescription || !plan.performanceDescription) { return null; }
	const otherPlanIds = [...new Set(shape.map((entry) => entry.planId).filter((id) => id !== plan.id))];
	const regionPlans: GrantPrefill['regionPlans'] = shape
		.filter((entry) => entry.planId === plan.id && entry.regionId != null)
		.map((entry) => ({ regionId: entry.regionId!, ...(entry.quantity ? { quantity: entry.quantity } : {}) }));
	return {
		deploymentDescription: plan.deploymentDescription,
		performanceDescription: plan.performanceDescription,
		regionPlans,
		otherPlanIds,
		instanceCount: selfHostedRowCount(shape),
	};
}

/** The instances a self-hosted shape names, one per row; null for a shape with a hosted row. */
export function selfHostedRowCount(shape: GrantShapeEntry[]): number | null {
	return shape.length > 0 && shape.every((entry) => entry.regionId == null) ? shape.length : null;
}

/**
 * The regionPlans a claim must carry: the comp's shape, verbatim, since central-manager admits the
 * claim only when the pairs match exactly. Hosted rows are the pairs as given; a self-hosted row
 * has no region, so the form's instances take the shape's rows in order: one instance per row, or
 * central-manager refuses the claim.
 */
export function plansFromShape(
	shape: GrantShapeEntry[],
	instances: UpsertClusterSchemaType['instances'],
	defaultOperationsApiPort: number,
): Array<
	{ planId: string; regionId: string; quantity?: number } | {
		planId: string;
		instanceFqdn: string;
		operationsApiPort: number;
		operationsApiSecure: boolean;
	}
> {
	const hosted = shape.filter((entry) => entry.regionId != null);
	if (hosted.length > 0) {
		return hosted.map((entry) => ({
			planId: entry.planId,
			regionId: entry.regionId!,
			...(entry.quantity ? { quantity: entry.quantity } : {}),
		}));
	}
	return instances.map((instance, index) => ({
		planId: (shape[index] ?? shape[0]).planId,
		instanceFqdn: instance.fqdn,
		operationsApiPort: instance.port || defaultOperationsApiPort,
		operationsApiSecure: instance.secure === 'true',
	}));
}
