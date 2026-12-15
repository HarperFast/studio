import { describe, expect, it } from 'vitest';
import {
	atLeastCurrent,
	buildRegionRows,
	changedFirst,
	changedFirstOrder,
	currentTarget,
	describeCapacityChanges,
	regionPlansFor,
	sameSizeTierLabel,
	targetChanged,
	targetInstances,
	targetsFromPlans,
	unplacedPlans,
} from './regionCapacity';
import { clusterPlans, lookup, planTypes } from './testFixtures';

const { rows } = buildRegionRows(clusterPlans, lookup, planTypes);
const [catalogRow, customRow] = rows;

describe('buildRegionRows', () => {
	it('offers a catalog region its own tier and the larger ones of the same family', () => {
		expect(catalogRow).toMatchObject({
			key: 'US East',
			kind: 'catalog',
			currentRegionId: 'us-low',
			currentInstances: 2,
		});
		expect(catalogRow.tiers).toEqual([
			{ regionId: 'us-low', label: '83ms, small distribution', instances: 2 },
			{ regionId: 'us-lower', label: '65ms, medium distribution', instances: 4 },
			{ regionId: 'us-lowest', label: '52ms, large distribution', instances: 6 },
		]);
	});

	it('offers only the tiers the plan allows', () => {
		const { rows: [row] } = buildRegionRows([{ planId: 'narrow', regionId: 'us-low' }], lookup, [
			{ id: 'narrow', allowedRegionIds: ['us-low', 'us-lowest'] },
		]);
		expect(row.tiers.map((tier) => tier.regionId)).toEqual(['us-low', 'us-lowest']);
	});

	it('keeps a region on its tier while its plan is one the catalog no longer lists', () => {
		const { rows: [row] } = buildRegionRows([{ planId: 'retired-plan', regionId: 'us-low' }], lookup, planTypes);
		expect(row.tiers.map((tier) => tier.regionId)).toEqual(['us-low']);
	});

	it('never offers a smaller tier', () => {
		const { rows: [row] } = buildRegionRows([{ planId: 'plan-standard', regionId: 'us-lower' }], lookup, planTypes);
		expect(row.tiers.map((tier) => tier.regionId)).toEqual(['us-lower', 'us-lowest']);
	});

	it('gives an organization region its units and instances per unit', () => {
		expect(customRow).toMatchObject({
			key: 'oreg-racks',
			kind: 'organization',
			currentQuantity: 2,
			currentInstances: 4,
			instancesPerUnit: 2,
		});
	});

	it('names a plan whose region the catalog no longer has, instead of dropping it', () => {
		expect(
			buildRegionRows([...clusterPlans, { planId: 'p', regionId: 'retired' }], lookup, planTypes).unresolvedRegionIds,
		)
			.toEqual(
				['retired'],
			);
	});
});

describe('targets', () => {
	it('starts every row at its current capacity', () => {
		expect(rows.map(currentTarget)).toEqual([
			{ key: 'US East', regionId: 'us-low' },
			{ key: 'oreg-racks', regionId: 'oreg-racks', quantity: 2 },
		]);
		expect(rows.some((row) => targetChanged(row, currentTarget(row)))).toBe(false);
	});

	it('reads a schedule’s targets by region family', () => {
		const targets = targetsFromPlans(rows, [
			{ planId: 'p', regionId: 'us-lowest' },
			{ planId: 'p', regionId: 'oreg-racks', quantity: 5 },
		], lookup);
		expect(targets).toEqual([
			{ key: 'US East', regionId: 'us-lowest' },
			{ key: 'oreg-racks', regionId: 'oreg-racks', quantity: 5 },
		]);
		expect(targets.map((target, index) => targetInstances(rows[index], target))).toEqual([6, 10]);
	});

	it('re-plans from the current capacity where the cluster has grown past the target', () => {
		const { rows: grown } = buildRegionRows(
			[
				{ planId: 'plan-standard', regionId: 'us-lowest' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
			],
			lookup,
			planTypes,
		);
		const planned = targetsFromPlans(grown, [
			{ planId: 'p', regionId: 'us-lower' },
			{ planId: 'p', regionId: 'oreg-racks', quantity: 4 },
		], lookup);
		expect(atLeastCurrent(grown, planned)).toEqual([
			{ key: 'US East', regionId: 'us-lowest' },
			{ key: 'oreg-racks', regionId: 'oreg-racks', quantity: 4 },
		]);
	});

	it('names a planned tier the plan no longer allows, but carries one the cluster has outgrown', () => {
		const { rows: narrowRows } = buildRegionRows([{ planId: 'narrow', regionId: 'us-lower' }], lookup, [
			{ id: 'narrow', allowedRegionIds: ['us-lower'] },
		]);
		expect(unplacedPlans(narrowRows, [{ planId: 'narrow', regionId: 'us-lowest' }], lookup)).toEqual(['us-lowest']);
		expect(unplacedPlans(narrowRows, [{ planId: 'narrow', regionId: 'us-low' }], lookup)).toEqual([]);
	});

	it('names planned regions a draft could not carry', () => {
		expect(unplacedPlans(rows, [
			{ planId: 'p', regionId: 'us-lower' },
			{ planId: 'p', regionId: 'retired' },
			{ planId: 'p', regionId: 'eu-low' },
		], lookup)).toEqual(['retired', 'eu-low']);
	});

	it('sends every region, a catalog plan without units', () => {
		expect(regionPlansFor(rows, [{ key: 'US East', regionId: 'us-lower' }, currentTarget(customRow)])).toEqual([
			{ planId: 'plan-standard', regionId: 'us-lower' },
			{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
		]);
	});

	it('puts the changed rows first and keeps the rest in order', () => {
		expect(changedFirst([{ id: 1, changed: false }, { id: 2, changed: true }, { id: 3, changed: false }])).toEqual([
			{ id: 2, changed: true },
			{ id: 1, changed: false },
			{ id: 3, changed: false },
		]);
	});
});

describe('changedFirstOrder', () => {
	it('lists the rows a draft changes first', () => {
		expect(changedFirstOrder(rows, [currentTarget(catalogRow), { ...currentTarget(customRow), quantity: 3 }])).toEqual([
			1,
			0,
		]);
	});
});

describe('describeCapacityChanges', () => {
	it('names each region the cluster gained, lost or resized, in the Current capacity column’s words', () => {
		const after = buildRegionRows(
			[
				{ planId: 'plan-standard', regionId: 'us-lower' },
				{ planId: 'plan-standard', regionId: 'eu-low' },
			],
			lookup,
			planTypes,
		).rows;
		expect(describeCapacityChanges(rows, after)).toEqual([
			'Current capacity in US East: 2 instances → 4 instances',
			'Region added: EU West, 2 instances',
			'Region removed: Racks',
		]);
	});

	it('names a plan change that leaves the instance count alone', () => {
		const after = buildRegionRows(
			[{ planId: 'plan-other', regionId: 'us-low' }, clusterPlans[1]],
			lookup,
			[...planTypes, { ...planTypes[0], id: 'plan-other' }],
		).rows;
		expect(describeCapacityChanges(rows, after)).toEqual(['The plan in US East changed.']);
	});
});

describe('sameSizeTierLabel', () => {
	it('names a chosen tier by its latency only when another tier has the same size', () => {
		expect(sameSizeTierLabel(catalogRow, { key: 'US East', regionId: 'us-lower' })).toBeUndefined();
		const twins = {
			...catalogRow,
			tiers: [...catalogRow.tiers, { regionId: 'us-lower-b', label: '60ms, medium distribution', instances: 4 }],
		};
		expect(sameSizeTierLabel(twins, { key: 'US East', regionId: 'us-lower-b' })).toBe('60ms, medium distribution');
		expect(sameSizeTierLabel(twins, { key: 'US East', regionId: 'us-low' })).toBeUndefined();
	});
});
