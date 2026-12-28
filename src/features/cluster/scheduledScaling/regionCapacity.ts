import { regionCohortKey, RegionLookup, ResolvedRegion } from '@/features/clusters/upsert/lib/regionLookup';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { RegionPlan } from '@/integrations/api/api.patch';
import { ScheduledRegionPlan } from '@/integrations/api/cluster/scaleSchedule';
import { pluralize } from '@/lib/pluralize';

/** A region the cluster runs in. A schedule can grow it but never add, remove or swap it. */
export interface RegionRow {
	/** The region family (catalog) or the organization region: the identity a target is matched by. */
	key: string;
	name: string;
	kind: 'catalog' | 'organization';
	planId: string;
	currentRegionId: string;
	/** Units of an organization region; absent for a catalog tier. */
	currentQuantity?: number;
	currentInstances: number;
	/** Organization region: instances per unit. */
	instancesPerUnit: number;
	/** Catalog: the current tier and every larger tier of the same family, smallest first. */
	tiers: Array<{ regionId: string; label: string; instances: number }>;
}

/** The capacity a row is set to after the scale-up. */
export interface RegionTarget {
	key: string;
	regionId: string;
	quantity?: number;
}

function tierLabel(region: ResolvedRegion): string {
	return region.kind === 'catalog' ? region.latencyDescription : region.name;
}

/**
 * The cluster's regions as schedule rows, or the ids of plans the lookup cannot resolve: the form refuses to open
 * then, as the cluster editor does, since sending the full plan set without them would remove them.
 */
export function buildRegionRows(
	plans: readonly RegionPlan[],
	lookup: RegionLookup,
	planTypes: readonly Pick<SchemaPlan, 'id' | 'allowedRegionIds'>[],
): { rows: RegionRow[]; unresolvedRegionIds: string[] } {
	const rows: RegionRow[] = [];
	const unresolvedRegionIds: string[] = [];
	for (const plan of plans) {
		const region = plan.regionId ? lookup.get(plan.regionId) : undefined;
		if (!region || !plan.regionId) {
			unresolvedRegionIds.push(plan.regionId ?? plan.planId);
			continue;
		}
		if (region.kind === 'organization') {
			const quantity = plan.quantity ?? 1;
			rows.push({
				key: regionCohortKey(region),
				name: region.name,
				kind: 'organization',
				planId: plan.planId,
				currentRegionId: region.id,
				currentQuantity: quantity,
				currentInstances: region.instanceCount * quantity,
				instancesPerUnit: region.instanceCount,
				tiers: [],
			});
			continue;
		}
		// A plan that names its regions allows only those tiers, as the cluster editor's latency picker does. A plan
		// the catalog no longer lists says nothing about what it allows, so its region keeps the tier it has.
		const planType = planTypes.find((candidate) => candidate.id === plan.planId);
		const allowed = planType?.allowedRegionIds;
		const family = [...lookup.values()].filter((candidate) =>
			candidate.kind === 'catalog' && candidate.name === region.name
			&& (candidate.id === region.id
				|| (!!planType && candidate.instanceCount > region.instanceCount
					&& (!allowed?.length || allowed.includes(candidate.id))))
		);
		rows.push({
			key: regionCohortKey(region),
			name: region.name,
			kind: 'catalog',
			planId: plan.planId,
			currentRegionId: region.id,
			currentInstances: region.instanceCount,
			instancesPerUnit: region.instanceCount,
			tiers: family
				.sort((a, b) => a.instanceCount - b.instanceCount || a.id.localeCompare(b.id))
				.map((tier) => ({ regionId: tier.id, label: tierLabel(tier), instances: tier.instanceCount })),
		});
	}
	return { rows, unresolvedRegionIds };
}

export function currentTarget(row: RegionRow): RegionTarget {
	return row.kind === 'organization'
		? { key: row.key, regionId: row.currentRegionId, quantity: row.currentQuantity }
		: { key: row.key, regionId: row.currentRegionId };
}

/** Instances a row would run at `target`; `undefined` for a tier that isn't one of the row's. */
export function targetInstances(row: RegionRow, target: RegionTarget | undefined): number | undefined {
	if (!target) { return undefined; }
	if (row.kind === 'organization') {
		return typeof target.quantity === 'number' ? row.instancesPerUnit * target.quantity : undefined;
	}
	return row.tiers.find((tier) => tier.regionId === target.regionId)?.instances;
}

/** The chosen tier's latency text when another tier of the row has the same size, so the size alone can't name it. */
export function sameSizeTierLabel(row: RegionRow, target: RegionTarget | undefined): string | undefined {
	const chosen = row.tiers.find((tier) => tier.regionId === target?.regionId);
	return chosen && row.tiers.some((tier) => tier !== chosen && tier.instances === chosen.instances)
		? chosen.label
		: undefined;
}

export function targetChanged(row: RegionRow, target: RegionTarget | undefined): boolean {
	if (!target) { return false; }
	return row.kind === 'organization'
		? target.quantity !== row.currentQuantity
		: target.regionId !== row.currentRegionId;
}

/** A schedule's planned target for each row, matched by region family; rows it doesn't name stay as they are. */
export function targetsFromPlans(
	rows: readonly RegionRow[],
	plans: readonly ScheduledRegionPlan[],
	lookup: RegionLookup,
): RegionTarget[] {
	return rows.map((row) => {
		const planned = plans.find((plan) => {
			const region = lookup.get(plan.regionId);
			return region && regionCohortKey(region) === row.key;
		});
		if (!planned) { return currentTarget(row); }
		if (row.kind === 'organization') {
			return { key: row.key, regionId: row.currentRegionId, quantity: planned.quantity ?? 1 };
		}
		return row.tiers.some((tier) => tier.regionId === planned.regionId)
			? { key: row.key, regionId: planned.regionId }
			: currentTarget(row);
	});
}

/**
 * The planned plans a draft could not carry: a region the catalog no longer has, one the cluster no longer runs, or a
 * tier its plan no longer allows. Opening an edit over one would send the full plan set without it.
 */
export function unplacedPlans(
	rows: readonly RegionRow[],
	plans: readonly ScheduledRegionPlan[],
	lookup: RegionLookup,
): string[] {
	return plans
		.filter((plan) => {
			const region = lookup.get(plan.regionId);
			const row = region && rows.find((candidate) => candidate.key === regionCohortKey(region));
			if (!region || !row) { return true; }
			// A tier the row can't offer is carried only when it is one the cluster has outgrown (a re-plan's case).
			return row.kind === 'catalog' && !row.tiers.some((tier) => tier.regionId === plan.regionId)
				&& region.instanceCount >= row.currentInstances;
		})
		.map((plan) => plan.regionId);
}

/** For a re-plan: the planned target, or the current capacity where the cluster has since grown past it. */
export function atLeastCurrent(rows: readonly RegionRow[], targets: readonly RegionTarget[]): RegionTarget[] {
	return rows.map((row, index) => {
		const target = targets[index];
		const planned = targetInstances(row, target);
		return planned === undefined || planned < row.currentInstances ? currentTarget(row) : target;
	});
}

export function changedFirst<T extends { changed: boolean }>(entries: readonly T[]): T[] {
	return [...entries.filter((entry) => entry.changed), ...entries.filter((entry) => !entry.changed)];
}

export function changedFirstOrder(rows: readonly RegionRow[], targets: readonly RegionTarget[]): number[] {
	return changedFirst(rows.map((row, index) => ({ index, changed: targetChanged(row, targets[index]) })))
		.map(({ index }) => index);
}

/** How the cluster's own capacity moved between two readings of it, in the words of the Current capacity column. */
export function describeCapacityChanges(before: readonly RegionRow[], after: readonly RegionRow[]): string[] {
	const instances = (count: number) => pluralize(count, 'instance', 'instances');
	const changes: string[] = [];
	for (const row of after) {
		const previous = before.find((candidate) => candidate.key === row.key);
		if (!previous) {
			changes.push(`Region added: ${row.name}, ${instances(row.currentInstances)}`);
		} else if (previous.currentInstances !== row.currentInstances) {
			changes.push(
				`Current capacity in ${row.name}: ${instances(previous.currentInstances)} → ${instances(row.currentInstances)}`,
			);
		} else if (previous.currentRegionId !== row.currentRegionId || previous.planId !== row.planId) {
			changes.push(`The plan in ${row.name} changed.`);
		}
	}
	for (const row of before) {
		if (!after.some((candidate) => candidate.key === row.key)) { changes.push(`Region removed: ${row.name}`); }
	}
	return changes.length ? changes : ["The cluster's plan changed."];
}

/** The cluster's full region plans after the scale-up: every region, an unchanged one as it is. */
export function regionPlansFor(rows: readonly RegionRow[], targets: readonly RegionTarget[]): ScheduledRegionPlan[] {
	return rows.map((row) => {
		const target = targets.find((candidate) => candidate.key === row.key) ?? currentTarget(row);
		return row.kind === 'organization'
			? { planId: row.planId, regionId: row.currentRegionId, quantity: target.quantity ?? row.currentQuantity }
			: { planId: row.planId, regionId: target.regionId };
	});
}

/** The plans as written for the cluster's current capacity, in the same shape the schedule sends. */
export function currentRegionPlans(rows: readonly RegionRow[]): ScheduledRegionPlan[] {
	return regionPlansFor(rows, rows.map(currentTarget));
}
