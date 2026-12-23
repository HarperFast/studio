import { expect, test } from '@playwright/test';
import { account, mockAccount, refusal } from './mockCentralManager';
import { clientSecret, mockRedirectingStripe } from './mockStripe';
import { cluster, organization } from './mockStudio';

const id = '86b2f0a4-3c1e-4f7d-9b0e-2a6d5c8e1f43';
const newClusterId = 'clu-tc9pqw20vrks2zik';

/** A new cluster an agent prepared, which waits for this person to approve it. */
const prepared = {
	id,
	organizationId: organization.id,
	clusterId: null,
	kind: 'CREATE',
	status: 'PENDING',
	summary: {
		clusterName: 'shop',
		version: '5.4.2',
		regions: [{
			regionId: 'reg-us-east',
			region: 'us-east',
			latency: 'Low latency',
			before: null,
			after: { planId: 'pla-pro', planName: 'Pro', instances: 2 },
		}],
	},
	price: { monthlyUsd: 240, termMonths: 12, termUsd: 2880 },
	expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
	decidedAt: null,
	result: null,
	error: null,
};

test('a change an agent prepared is approved at the price shown, on a first card that its bank must authorize', async ({ page }) => {
	let stripeId: string | undefined;
	let billing: object | undefined;
	let applied: object | undefined;
	const writes = await mockAccount(page, {
		[`GET /Organization/${organization.id}`]: () => ({ json: { ...organization, stripeId, billing } }),
		[`GET /ClusterChangeRequest/${id}`]: () => ({ json: applied ?? { ...prepared, hasPaymentMethod: !!billing } }),
		'POST /StripeAccount/': ({ organizationId }) => {
			if (stripeId) {
				return refusal(409, 'Stripe account already exists for this organization');
			}
			stripeId = 'cus_fixture';
			return { json: { organizationId, userId: account.id, stripeCustomerId: stripeId, clientSecret } };
		},
		'POST /Payment/': ({ organizationId }) =>
			organizationId === organization.id ? { json: { clientSecret } } : refusal(403, 'Forbidden'),
		'PUT /Payment/': () => {
			billing = { paymentMethod: { brand: 'visa', last4: '4242', status: 'pass', expMonth: 12, expYear: 2030 } };
			return { status: 204 };
		},
		[`POST /ClusterChangeRequest/${id}/approve`]: () => {
			const result = { clusterId: newClusterId, workflowId: 'wfl-fixture' };
			applied = {
				...prepared,
				status: 'APPLIED',
				clusterId: newClusterId,
				decidedAt: new Date().toISOString(),
				result,
			};
			return { json: applied };
		},
		[`GET /Cluster/${newClusterId}`]: () => ({
			json: { ...cluster, id: newClusterId, name: 'shop', status: 'PROVISIONING', instances: [] },
		}),
	});
	await mockRedirectingStripe(page);
	const change = `#/${organization.id}/change-requests/${id}`;
	const approve = page.getByRole('button', { name: 'Approve and pay' });
	await page.goto(`/${change}`);
	await expect(page.getByRole('complementary', { name: 'Price summary' })).toContainText('$240.00');
	await expect(page.getByText('Add a payment method to approve this change.')).toBeVisible();
	await expect(approve).toBeDisabled();

	const back = page.waitForURL(({ searchParams }) => searchParams.has('setup_intent'));
	await page.getByRole('button', { name: 'Add Payment Method' }).click();
	await back;
	await expect(page.getByText('VISA ending in 4242')).toBeVisible();
	await expect(page).toHaveURL(({ hash, search }) => hash === change && !search);

	await approve.click();
	await expect(page.getByRole('heading', { name: 'Your cluster is being created' })).toBeVisible();
	// A page asks for a new client secret whenever it finds a billing account, and again if a poll does.
	expect(writes.filter(({ request }) => request !== 'POST /Payment/')).toEqual([
		{ request: 'POST /StripeAccount/', body: { organizationId: organization.id } },
		{ request: 'PUT /Payment/', body: { paymentMethodId: 'pm_fixture', organizationId: organization.id } },
		{ request: `POST /ClusterChangeRequest/${id}/approve`, body: { expectedMonthlyUsd: 240 } },
	]);
});
