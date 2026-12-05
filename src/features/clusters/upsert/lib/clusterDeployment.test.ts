import type { SchemaPlan } from '@/integrations/api/api.gen';
import { describe, expect, it } from 'vitest';
import { clusterDeployment, deploymentTypeOf, movesDeployment, selectablePlansOfType } from './clusterDeployment';

const PLANS = [
	{ id: 'level-1', deploymentType: 'dedicated', deploymentDescription: 'Dedicated' },
	{ id: 'hobbyist', deploymentType: 'colocated', deploymentDescription: 'Shared' },
];
const DEDICATED = { deploymentType: 'dedicated', deploymentDescription: 'Dedicated' };
const SHARED = { deploymentType: 'colocated', deploymentDescription: 'Shared' };
const ON_YOUR_SERVERS = { deploymentType: 'self-hosted', deploymentDescription: 'On your servers' };
const on = (...plans: { planId: string; regionId?: string }[]) => ({ plans });

describe(clusterDeployment, () => {
	it('reads the deployment of a plan the catalogue lists', () => {
		expect(clusterDeployment(on({ planId: 'level-1', regionId: 'us-1' }), PLANS)).toEqual(DEDICATED);
	});

	it('names a listed plan by its own label when its type carries several', () => {
		const highMem = { id: 'high-mem', deploymentType: 'dedicated', deploymentDescription: 'Dedicated High-Mem' };
		const cluster = { plans: [{ planId: 'high-mem', regionId: 'us-1' }], deploymentType: 'dedicated' as const };
		expect(clusterDeployment(cluster, [...PLANS, highMem])).toEqual({
			deploymentType: 'dedicated',
			deploymentDescription: 'Dedicated High-Mem',
		});
	});

	it('reads a retired plan from the cluster, in the catalogue’s words', () => {
		const selfHosted = [...PLANS, {
			id: 'sh',
			deploymentType: 'self-hosted',
			deploymentDescription: 'On your servers',
		}];
		expect(clusterDeployment(on({ planId: 'self-hosted-legacy' }), selfHosted)).toEqual(ON_YOUR_SERVERS);
		expect(clusterDeployment(on({ planId: 'retired-basic' }), selfHosted)).toEqual(ON_YOUR_SERVERS);
		expect(clusterDeployment(on({ planId: 'fabric-block-level-0', regionId: 'us-1' }), PLANS)).toEqual(SHARED);
	});

	it('reads a retired plan’s deployment from central manager, in the catalogue’s words', () => {
		const retired = { planId: 'retired-dedicated', regionId: 'us-1' };
		expect(clusterDeployment({ plans: [retired], deploymentType: 'dedicated' }, PLANS)).toEqual(DEDICATED);
		expect(clusterDeployment({ plans: [retired], deploymentType: 'colocated' }, PLANS)).toEqual(SHARED);
		expect(clusterDeployment({ plans: [retired], deploymentType: null }, PLANS)).toBeNull();
	});

	it('says nothing it cannot tell', () => {
		expect(clusterDeployment(on({ planId: 'self-hosted-legacy' }), PLANS)).toBeNull();
		expect(clusterDeployment(on({ planId: 'retired-dedicated', regionId: 'us-1' }), PLANS)).toBeNull();
		expect(clusterDeployment({ plans: [] }, PLANS)).toBeNull();
		expect(clusterDeployment(undefined, PLANS)).toBeNull();
	});
});

describe(movesDeployment, () => {
	const CATALOGUE = {
		Dedicated: { High: { deploymentType: 'dedicated' } },
		'Dedicated High-Mem': { High: { deploymentType: 'dedicated' } },
		Shared: { Low: { deploymentType: 'colocated' } },
	};

	it('compares deployment types, not labels', () => {
		expect(movesDeployment(DEDICATED, 'Dedicated High-Mem', CATALOGUE)).toBe(false);
		expect(movesDeployment(DEDICATED, 'Shared', CATALOGUE)).toBe(true);
	});

	it('treats a label the catalogue lacks as a move, and an unknown deployment as none', () => {
		expect(movesDeployment(DEDICATED, 'Retired', CATALOGUE)).toBe(true);
		expect(movesDeployment(null, 'Shared', CATALOGUE)).toBe(false);
	});
});

describe(deploymentTypeOf, () => {
	it('reads a label’s type from its plans, and nothing for a label the catalogue lacks', () => {
		const catalogue = { 'On your servers': { Basic: { deploymentType: 'self-hosted' } } };
		expect(deploymentTypeOf('On your servers', catalogue)).toBe('self-hosted');
		expect(deploymentTypeOf('Self-Hosted', catalogue)).toBeUndefined();
	});
});

describe(selectablePlansOfType, () => {
	const plan = (id: string, deploymentType: string, priceUsd: number) =>
		({ id, deploymentType, priceUsd }) as SchemaPlan;
	const CATALOGUE = {
		Trial: { Trial: plan('trial', 'colocated', 0) },
		Colocated: { Large: plan('large', 'colocated', 300), Small: plan('small', 'colocated', 85) },
		Dedicated: { High: plan('high', 'dedicated', 50) },
	};

	it('lists the tiers an existing cluster may pick, cheapest first, from any label of the type', () => {
		expect(selectablePlansOfType('colocated', CATALOGUE).map((plan) => plan.id)).toEqual(['small', 'large']);
		expect(selectablePlansOfType('self-hosted', CATALOGUE)).toEqual([]);
	});
});
