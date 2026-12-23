import { expect, test } from '@playwright/test';
import { account, currentUser, member, mockAccount, refusal } from './mockCentralManager';
import { cluster, organization } from './mockStudio';

test('an organization is deleted only once its clusters are, and Back does not bring it up again', async ({ page }) => {
	let status = 'RUNNING';
	let deleted = false;
	const other = { id: 'org-other', name: 'Other' };
	const writes = await mockAccount(page, {
		'GET /User/current': () =>
			currentUser({
				...account,
				roles: { ...(deleted ? {} : account.roles), ...member('developer', {}, other).roles },
			}),
		[`GET /Organization/${organization.id}`]: () =>
			deleted ? refusal(403, 'Forbidden') : { json: { ...organization, clusters: [{ ...cluster, status }] } },
		[`GET /Organization/${other.id}`]: () => ({ json: { ...other, subdomain: 'other', clusters: [] } }),
		'GET /OrganizationRegion/': () => ({ json: [] }),
		[`DELETE /Organization/${organization.id}`]: () => {
			if (status !== 'TERMINATED') {
				return refusal(403, 'Cannot delete organization with active clusters');
			}
			deleted = true;
			return { json: { id: organization.id, deleted: true } };
		},
	});
	const dialog = page.getByRole('dialog', { name: 'Are you sure you want to delete this organization?' });
	const askToDelete = async () => {
		// Only the organization you may delete has options.
		await page.getByRole('button', { name: 'Options' }).click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
	};
	await page.goto(`/#/${organization.id}`);
	await expect(page.getByRole('heading', { name: 'Clusters', exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Home' }).click();
	await askToDelete();
	await expect(dialog.getByRole('status')).toContainText('Production · Running');
	await expect(dialog.getByRole('button', { name: 'Delete' })).toBeDisabled();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	status = 'TERMINATED';
	await askToDelete();
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('link', { name: 'Open Other' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Open Fixture' })).toHaveCount(0);
	expect(writes).toEqual([{ request: `DELETE /Organization/${organization.id}`, body: null }]);
	await page.goBack();
	await expect(page.getByRole('heading', { name: 'No Access to This Organization' })).toBeVisible();
});
