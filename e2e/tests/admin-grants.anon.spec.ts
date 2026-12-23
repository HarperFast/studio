import { expect, test } from '@playwright/test';
import { mockAccount, refusal, staff } from './mockCentralManager';

const comp = {
	id: 'cgr-comp',
	organizationId: 'org-acme',
	clusterId: 'clu-shop',
	source: 'comped',
	status: 'ACTIVE',
	origin: 'admin',
	cadence: 'anniversary',
	startsAt: '2026-03-01T12:00:00.000Z',
	cycleAnchor: '2026-03-01T12:00:00.000Z',
	endsAt: null,
	expiryPolicy: 'none',
	currentStage: null,
	allowedPlanIds: null,
	allowedRegionIds: null,
	shape: [{ planId: 'pln-medium', regionId: 'us-1' }],
	reason: 'Launch partner',
	isActive: true,
	timeline: null,
	nextCycleAt: null,
};
const biller = staff(
	'fabric_staff',
	'org:read',
	'plan:read',
	'region:read',
	'grant:read',
	'grant:write',
	'billing:write',
);

test('a switch to paid that a refused card stopped can be tried again, and then shows in the list', async ({ page }) => {
	let cardExpired = true;
	let grant: object = comp;
	const writes = await mockAccount(page, {
		'GET /Admin/GrantReporting?status=ACTIVE&order=ends-at': () => ({
			json: { grants: [grant], returned: 1, matched: 1, truncated: false, limit: 500, order: 'ends-at', search: null },
		}),
		'POST /Admin/ClusterGrant': () => {
			if (cardExpired) {
				return refusal(402, 'Your payment card has expired. Update it under Billing, then try again.');
			}
			grant = {
				...comp,
				id: 'cgr-paid',
				source: 'purchased',
				origin: 'derived',
				shape: null,
				reason: `switchover from comped grant ${comp.id}: Contract signed`,
			};
			return {
				status: 201,
				json: { id: 'cgr-paid', clusterId: comp.clusterId, source: 'purchased', replacedGrantId: comp.id },
			};
		},
		'GET /Admin/ExpiryPolicy/': () => ({ json: { editableAtRuntime: false, policies: {} } }),
		'GET /Admin/Plan/': () => ({ json: [] }),
		'GET /Admin/Organization/': () => ({ json: [{ id: 'org-acme', name: 'Acme' }] }),
	}, biller);

	await page.goto('/#/admin/grants');
	await page.getByRole('button', { name: `Edit ${comp.id}` }).click();
	const form = page.getByRole('dialog', { name: 'Edit grant' });
	const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'Switch to paid' });
	await form.getByLabel('Reason').fill('Contract signed');
	await form.getByRole('button', { name: 'Switch to paid' }).click();
	await confirm.click();
	await expect(page.getByText('Your payment card has expired.')).toBeVisible();
	await expect(form.getByLabel('Reason')).toHaveValue('Contract signed');

	cardExpired = false;
	await form.getByRole('button', { name: 'Switch to paid' }).click();
	await confirm.click();
	await expect(page.getByRole('row').filter({ hasText: 'cgr-paid' })).toContainText('purchased');
	await expect(page.getByRole('button', { name: `Edit ${comp.id}` })).toHaveCount(0);
	const charge = {
		request: 'POST /Admin/ClusterGrant',
		body: { clusterId: comp.clusterId, source: 'purchased', replaceGrantId: comp.id, reason: 'Contract signed' },
	};
	expect(writes).toEqual([charge, charge]);
});
