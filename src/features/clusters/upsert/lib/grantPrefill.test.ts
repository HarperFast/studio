import { SchemaPlan } from '@/integrations/api/api.gen';
import { GrantShapeEntry } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import { plansFromShape, prefillFromGrant, selfHostedRowCount } from './grantPrefill';

const plan = (id: string, deployment: string, performance: string) =>
	({ id, deploymentDescription: deployment, performanceDescription: performance }) as SchemaPlan;
const LEVEL_1 = plan('fabric-block-level-1', 'Colocated', 'Medium');
const DEDICATED = plan('fabric-block-dedicated-2', 'Dedicated', 'High');
const SELF_HOSTED = plan('self-hosted-2', 'Self-Hosted', 'Standard');
const PLANS = [LEVEL_1, DEDICATED, SELF_HOSTED];

const shape = (...entries: Array<[string, string | null]>): GrantShapeEntry[] =>
	entries.map(([planId, regionId]) => ({ planId, regionId }));
const prefill = (entries: GrantShapeEntry[] | null) => prefillFromGrant({ shape: entries }, PLANS);

describe('prefillFromGrant', () => {
	it('is null for a grant without a shape, or whose plan the catalogue does not know', () => {
		expect(prefillFromGrant(null, PLANS)).toBeNull();
		expect(prefill(null)).toBeNull();
		expect(prefill([])).toBeNull();
		expect(prefill(shape(['plan-retired', 'us-1']))).toBeNull();
	});

	it('takes the first plan and the regions the shape pairs with it', () => {
		expect(prefill(shape([LEVEL_1.id, 'us-1'], [LEVEL_1.id, 'eu-1']))).toEqual({
			deploymentDescription: 'Colocated',
			performanceDescription: 'Medium',
			regionPlans: [{ regionId: 'us-1' }, { regionId: 'eu-1' }],
			otherPlanIds: [],
			instanceCount: null,
		});
	});

	it('gives an organization region one unit when the shape records none, as central-manager stores one', () => {
		expect(
			prefill([{ planId: LEVEL_1.id, regionId: 'us-1' }, { planId: LEVEL_1.id, regionId: 'oreg-1' }, {
				planId: LEVEL_1.id,
				regionId: 'oreg-2',
				quantity: 3,
			}])?.regionPlans,
		).toEqual([{ regionId: 'us-1' }, { regionId: 'oreg-1', quantity: 1 }, {
			regionId: 'oreg-2',
			quantity: 3,
		}]);
	});

	// The pickers show one plan; a shape carrying two is reported rather than silently reduced.
	it("shows only the first plan's regions and reports the other plan", () => {
		const result = prefill(shape([LEVEL_1.id, 'us-1'], [DEDICATED.id, 'us-ded']));
		expect(result?.regionPlans).toEqual([{ regionId: 'us-1' }]);
		expect(result?.otherPlanIds).toEqual([DEDICATED.id]);
	});

	it('prefills a dedicated plan with its deployment and region id', () => {
		expect(prefill(shape([DEDICATED.id, 'us-ded']))).toMatchObject({
			deploymentDescription: 'Dedicated',
			performanceDescription: 'High',
			regionPlans: [{ regionId: 'us-ded' }],
		});
	});

	it('keeps a region the plan cannot be placed in today', () => {
		// A comp may name a region with no host today. The rows carry its id, which validation reports as
		// unavailable, rather than keep the previous grant's rows.
		const result = prefillFromGrant({ shape: shape([LEVEL_1.id, 'us-ded']) }, PLANS);
		expect(result?.regionPlans).toEqual([{ regionId: 'us-ded' }]);
	});

	it('gives a self-hosted plan no regions, and one instance per row', () => {
		expect(prefill(shape([SELF_HOSTED.id, null]))).toEqual({
			deploymentDescription: 'Self-Hosted',
			performanceDescription: 'Standard',
			regionPlans: [],
			otherPlanIds: [],
			instanceCount: 1,
		});
	});
});

describe('plansFromShape', () => {
	const instances = [
		{ fqdn: 'a.example.com', port: 9925, secure: 'true' as const },
		{ fqdn: 'b.example.com', port: 0, secure: 'false' as const },
	];

	// The claim must carry the shape's pairs exactly, so hosted rows go through untouched — including
	// a second plan the pickers could not show.
	it('sends hosted pairs verbatim', () => {
		expect(plansFromShape(shape([LEVEL_1.id, 'us-1'], [DEDICATED.id, 'us-ded']), instances, 9925)).toEqual([
			{ planId: LEVEL_1.id, regionId: 'us-1' },
			{ planId: DEDICATED.id, regionId: 'us-ded' },
		]);
	});

	it("claims an org region at the shape's quantity, which central-manager matches", () => {
		expect(
			plansFromShape([{ planId: LEVEL_1.id, regionId: 'oreg-1', quantity: 3 }], instances, 9925),
		).toEqual([{ planId: LEVEL_1.id, regionId: 'oreg-1', quantity: 3 }]);
		expect(prefill([{ planId: LEVEL_1.id, regionId: 'oreg-1', quantity: 3 }])?.regionPlans).toEqual([
			{ regionId: 'oreg-1', quantity: 3 },
		]);
	});

	it('pairs self-hosted instances with the shape rows in order', () => {
		expect(
			plansFromShape(shape([SELF_HOSTED.id, null], ['self-hosted-other', null]), instances, 9925).map((row) =>
				row.planId
			),
		).toEqual([SELF_HOSTED.id, 'self-hosted-other']);
	});

	it('counts the instances a self-hosted shape covers, and none for a hosted one', () => {
		expect(selfHostedRowCount(shape([SELF_HOSTED.id, null], [SELF_HOSTED.id, null]))).toBe(2);
		expect(selfHostedRowCount(shape([LEVEL_1.id, 'us-1']))).toBeNull();
		expect(selfHostedRowCount([])).toBeNull();
	});

	it('gives every instance the self-hosted plan when the shape has no regions', () => {
		expect(plansFromShape(shape([SELF_HOSTED.id, null]), instances, 9925)).toEqual([
			{
				planId: SELF_HOSTED.id,
				instanceFqdn: 'a.example.com',
				operationsApiPort: 9925,
				operationsApiSecure: true,
			},
			{
				planId: SELF_HOSTED.id,
				instanceFqdn: 'b.example.com',
				operationsApiPort: 9925,
				operationsApiSecure: false,
			},
		]);
	});
});
