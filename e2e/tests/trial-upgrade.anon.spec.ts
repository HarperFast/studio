import { expect, test } from '@playwright/test';
import { mockAccount, refusal } from './mockCentralManager';
import { addCardButton, clientSecret, mockRedirectingStripe } from './mockStripe';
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
const paid = {
	id: 'gra-paid',
	source: 'purchased',
	status: 'ACTIVE',
	isActive: true,
	startsAt: inDays(0),
	endsAt: null as string | null,
	expiryPolicy: 'none',
	currentStage: null as string | null,
	stageUpdatedAt: null as string | null,
	allowedPlanIds: null,
	allowedRegionIds: null,
	timeline: null,
};
const trial = {
	...paid,
	id: 'gra-trial',
	source: 'trial',
	startsAt: inDays(-29),
	endsAt: inDays(1),
	expiryPolicy: 'consumer-trial',
	currentStage: 'FINAL_WARNING',
	stageUpdatedAt: inDays(-1),
};
const onPlan = (planId: string, grant: typeof paid) => ({
	...cluster,
	fqdn: 'production.example.test',
	plans: [{ planId, regionId: 'us-1' }],
	deploymentType: 'colocated',
	grant,
	conversionState: null,
	workflowId: null as string | null,
});
const update = {
	id: 'wfl-fixture',
	type: 'SCALE_CLUSTER',
	status: 'RUNNING',
	phase: 'run',
	pause: null,
	failedInstanceIds: [],
	message: null,
	command: null,
};

test('a trial about to end becomes a paid plan, on a first card that its bank must authorize', async ({ page }) => {
	let billing: object | undefined;
	let current = onPlan('fabric-block-trial', trial);
	let workflow: object | undefined;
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
		[`PUT /Cluster/${cluster.id}`]: ({ regionPlans }) => {
			workflow = update;
			current = {
				...current,
				status: 'UPDATING',
				workflowId: update.id,
				instances: current.instances.map(instance => ({ ...instance, status: 'UPDATING' })),
			};
			return {
				json: {
					id: cluster.id,
					regionPlans,
					instancesAdded: [],
					instancesUpdated: ['ins-one'],
					instancesDeleted: [],
					workflowId: update.id,
				},
			};
		},
		[`GET /Cluster/${cluster.id}/workflow`]: () => workflow ? { json: workflow } : refusal(404, 'Workflow not found'),
	});
	await mockRedirectingStripe(page);
	await page.goto(`${clusterPath}/instances`);
	await page.getByRole('link', { name: 'Choose a Plan' }).click();
	await expect(page.getByRole('combobox').filter({ hasText: 'Hobbyist' })).toBeVisible();
	await page.getByRole('button', { name: 'Confirm Payment Details' }).click();

	const addCard = await addCardButton(page);
	const back = page.waitForURL(({ searchParams }) => searchParams.has('setup_intent'));
	await addCard.click();
	await back;
	await expect(page.getByText('VISA ending in 4242')).toBeVisible();
	await page.getByRole('button', { name: 'Edit Cluster' }).click();
	// Studio says "Here we go!" before it has read how the update is doing, so wait for that first.
	await expect(page.getByText('1 Updating')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Here we go!' })).toBeVisible();
	workflow = { ...update, status: 'SUCCEEDED' };
	current = onPlan('fabric-block-hobbyist', paid);
	await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
	expect(writes.filter(({ request }) => request !== 'POST /Payment/')).toEqual([
		{ request: 'PUT /Payment/', body: { paymentMethodId: 'pm_fixture', organizationId: organization.id } },
		{
			request: `PUT /Cluster/${cluster.id}`,
			body: { regionPlans: [{ planId: 'fabric-block-hobbyist', regionId: 'us-1' }] },
		},
	]);
});
