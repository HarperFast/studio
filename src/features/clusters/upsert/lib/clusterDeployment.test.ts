import { describe, expect, it } from 'vitest';
import { clusterDeployment } from './clusterDeployment';

const PLANS = [
	{ id: 'level-1', deploymentType: 'dedicated', deploymentDescription: 'Dedicated' },
	{ id: 'hobbyist', deploymentType: 'colocated', deploymentDescription: 'Shared' },
];
const on = (...plans: { planId: string; regionId?: string }[]) => ({ plans });

describe(clusterDeployment, () => {
	it('reads the deployment of a plan the catalogue lists', () => {
		expect(clusterDeployment(on({ planId: 'level-1', regionId: 'us-1' }), PLANS)).toBe('Dedicated');
	});

	// The catalogue hides inactive plans, so a retired one is read from the cluster itself.
	it('reads a retired plan from the cluster', () => {
		expect(clusterDeployment(on({ planId: 'self-hosted-legacy' }), PLANS)).toBe('Self-Hosted');
		expect(clusterDeployment(on({ planId: 'retired-basic' }), PLANS)).toBe('Self-Hosted');
		expect(clusterDeployment(on({ planId: 'fabric-block-level-0', regionId: 'us-1' }), PLANS)).toBe('Colocated');
	});

	it('reads a retired plan’s deployment from central manager, in the catalogue’s words', () => {
		const retired = { planId: 'retired-dedicated', regionId: 'us-1' };
		expect(clusterDeployment({ plans: [retired], deploymentType: 'dedicated' }, PLANS)).toBe('Dedicated');
		expect(clusterDeployment({ plans: [retired], deploymentType: 'colocated' }, PLANS)).toBe('Shared');
		expect(clusterDeployment({ plans: [retired], deploymentType: null }, PLANS)).toBeNull();
	});

	it('says nothing it cannot tell', () => {
		expect(clusterDeployment(on({ planId: 'retired-dedicated', regionId: 'us-1' }), PLANS)).toBeNull();
		expect(clusterDeployment({ plans: [] }, PLANS)).toBeNull();
		expect(clusterDeployment(undefined, PLANS)).toBeNull();
	});
});
