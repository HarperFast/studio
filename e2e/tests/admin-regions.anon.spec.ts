import { expect, test } from '@playwright/test';
import { mockAccount, staff } from './mockCentralManager';

/** Offered to every customer. */
const shared = {
	id: 'us-ne-1',
	region: 'US-NE',
	instanceCount: 2,
	purchasedBlockMultiplier: 1,
	latencyDescription: '49ms, small distribution',
	linodePreferredLocations: ['us-east'],
	gcpPreferredLocations: ['us-east1-b'],
	active: true,
	organizationIds: null,
};
/** Offered to Acme alone. */
const acmeTerms = {
	region: 'US-NE',
	instanceCount: 2,
	purchasedBlockMultiplier: 1,
	latencyDescription: '45ms, spread over two cities',
	linodePreferredLocations: ['us-east'],
	gcpPreferredLocations: [],
	forceLocations: false,
	active: true,
	organizationIds: ['org-acme'],
};
const newark = {
	id: 'linode-us-east',
	regions: ['US', 'US-NE', 'Global'],
	cloudProvider: 'linode',
	location: 'us-east',
	locationName: 'Newark, New Jersey, USA',
};
const organizations = { 'GET /Admin/Organization/': () => ({ json: [{ id: 'org-acme', name: 'Acme' }] }) };

test('a private region stays private when both its instances are pinned to one city', async ({ page }) => {
	let region = { id: 'acme-1', ...acmeTerms };
	const writes = await mockAccount(page, {
		...organizations,
		'GET /Admin/Region/': () => ({ json: [shared, region] }),
		'GET /Location/': () => ({ json: [newark] }),
		'PATCH /Admin/Region/acme-1': (changes) => {
			region = { ...region, ...changes };
			return { status: 204 };
		},
	}, staff('fabric_admin', 'org:read', 'region:read', 'region:write'));
	await page.goto('/#/admin/regions');

	const dialog = page.getByRole('dialog', { name: 'Edit region' });
	await page.getByRole('button', { name: `Edit ${shared.id}` }).click();
	await dialog.getByLabel('Instance count').fill('5');
	await dialog.getByRole('button', { name: 'Cancel' }).click();

	await page.getByRole('button', { name: 'Edit acme-1' }).click();
	await dialog.getByRole('button', { name: 'Linode preferred locations' }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Newark, New Jersey, USA (us-east)' }).click();
	await page.keyboard.press('Escape');
	await dialog.getByRole('checkbox', { name: 'Force locations' }).check();
	await dialog.getByLabel('Latency description').fill('45ms, both in Newark');
	await dialog.getByRole('button', { name: 'Save changes' }).click();
	await expect(page.getByRole('row').filter({ hasText: '45ms, both in Newark' })).toContainText('Acme');
	expect(writes).toEqual([{
		request: 'PATCH /Admin/Region/acme-1',
		body: {
			...acmeTerms,
			latencyDescription: '45ms, both in Newark',
			linodePreferredLocations: ['us-east', 'us-east'],
			forceLocations: true,
		},
	}]);
});

test('read-only staff see the regions and are offered no way to change them', async ({ page }) => {
	await mockAccount(
		page,
		{ ...organizations, 'GET /Admin/Region/': () => ({ json: [shared] }) },
		staff('fabric_readonly', 'org:read', 'region:read'),
	);
	await page.goto('/#/admin/regions');
	await expect(page.getByRole('cell', { name: shared.id, exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: /^(Create region|Edit )/ })).toHaveCount(0);
});
