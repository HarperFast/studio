import { expect, test } from '@playwright/test';
import { mockAccount } from './mockCentralManager';
import { clientSecret, mockRedirectingStripe } from './mockStripe';
import { cluster, clusterPath, organization } from './mockStudio';

const plan = (id: string, performanceDescription: string, priceUsd: number) => ({
	id,
	deploymentType: 'colocated',
	deploymentDescription: 'Colocated',
	performanceDescription,
	priceUsd,
	planLimits: { expirationMonths: 1 },
});
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const trial = {
	id: 'gra-fixture',
	source: 'trial',
	status: 'ACTIVE',
	isActive: true,
	startsAt: inDays(-29),
	endsAt: inDays(1),
	expiryPolicy: 'consumer-trial',
	currentStage: 'FINAL_WARNING',
	stageUpdatedAt: inDays(-1),
	allowedPlanIds: null,
	allowedRegionIds: null,
	timeline: null,
};
const onTrial = {
	...cluster,
	fqdn: 'production.example.test',
	plans: [{ planId: 'fabric-block-trial', regionId: 'us-1' }],
	deploymentType: 'colocated',
	grant: trial,
	conversionState: null,
};

test('a trial about to end becomes a paid plan, on a first card that its bank must authorize', async ({ page }) => {
	let billing: object | undefined;
	let current: object = onTrial;
	const writes = await mockAccount(page, {
		[`GET /Organization/${organization.id}`]: () => ({
			json: { ...organization, clusters: [current], stripeId: 'cus_fixture', billing },
		}),
		[`GET /Cluster/${cluster.id}`]: () => ({ json: current }),
		'GET /Plan/': () => ({
			json: [
				plan('fabric-block-trial', '30-day trial (1K read/min)', 0),
				plan('fabric-block-hobbyist', 'Hobbyist (1K read/min)', 20),
				plan('fabric-block-level-1', 'Medium (10K read/min)', 85),
			],
		}),
		'GET /Region/': () => ({ json: [{ id: 'us-1', region: 'US', latencyDescription: '83ms', instanceCount: 1 }] }),
		'GET /OrganizationRegion/': () => ({ json: [] }),
		'GET /HarperVersions/': () => ({ json: { value: [{ name: 'stable', version: '5.4.0' }] } }),
		'POST /Payment/': () => ({ json: { clientSecret } }),
		'PUT /Payment/': () => {
			billing = { paymentMethod: { brand: 'visa', last4: '4242', status: 'pass', expMonth: 12, expYear: 2030 } };
			return { status: 204 };
		},
		[`PUT /Cluster/${cluster.id}`]: () => {
			current = { ...onTrial, conversionState: 'FAILED' };
			return { json: { id: cluster.id, instancesUpdated: [] } };
		},
	});
	await mockRedirectingStripe(page);
	await page.goto(`${clusterPath}/instances`);
	await page.getByRole('link', { name: 'Choose a Plan' }).click();
	await expect(page.getByRole('combobox').filter({ hasText: 'Hobbyist' })).toBeVisible();
	await page.getByRole('button', { name: 'Confirm Payment Details' }).click();

	const back = page.waitForURL(({ searchParams }) => searchParams.has('setup_intent'));
	await page.getByRole('button', { name: 'Add Payment Method' }).click();
	await back;
	await expect(page.getByText('VISA ending in 4242')).toBeVisible();
	await page.getByRole('button', { name: 'Edit Cluster' }).click();
	await expect(page.getByRole('heading', { name: 'Your upgrade did not go through' })).toBeVisible();
	expect(writes.filter(({ request }) => request.startsWith('PUT'))).toEqual([
		{ request: 'PUT /Payment/', body: { paymentMethodId: 'pm_fixture', organizationId: organization.id } },
		{
			request: `PUT /Cluster/${cluster.id}`,
			body: { regionPlans: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }] },
		},
	]);
});
