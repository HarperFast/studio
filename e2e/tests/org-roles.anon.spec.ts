import { expect, test } from '@playwright/test';
import { mockAccount } from './mockCentralManager';
import { cluster, organization } from './mockStudio';

const role = (roleName: string) => ({
	id: `rol-${roleName}`,
	roleName,
	organizationId: organization.id,
	userIds: [],
	users: [],
});
const none = { create: false, view: false, update: false, delete: false };

test('a role for one cluster gives nothing beyond it', async ({ page }) => {
	const roles = [role('admin')];
	const writes = await mockAccount(page, {
		[`GET /Organization/${organization.id}`]: () => ({
			json: { ...organization, clusters: [cluster, { ...cluster, id: 'clu-other', name: 'Staging' }] },
		}),
		[`GET /OrganizationRole/${organization.id}`]: () => ({ json: roles }),
		'POST /Role/': ({ name, organizationId, ...rights }) => {
			roles.push(role(String(name)));
			return { json: { id: `rol-${name}`, role: name, organization: { id: organizationId, ...rights } } };
		},
	});
	await page.goto(`/#/${organization.id}/roles`);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Create role' });
	await dialog.getByLabel('Role name').fill('production_deployers');
	const unwanted = [
		'Roles: View',
		'Roles: Create',
		'Roles: Update',
		'Roles: Delete',
		'Clusters: Create',
		'Clusters: Delete',
	];
	for (const right of unwanted) {
		await dialog.getByRole('checkbox', { name: right }).uncheck();
	}
	await dialog.getByRole('combobox', { name: 'Cluster access' }).click();
	await page.getByRole('option', { name: 'Selected clusters' }).click();
	await dialog.getByRole('checkbox', { name: 'Production' }).check();
	await dialog.getByRole('button', { name: 'Create role' }).click();
	await expect(page.getByRole('row', { name: /^production_deployers/ })).toBeVisible();
	expect(writes).toEqual([{
		request: 'POST /Role/',
		body: {
			name: 'production_deployers',
			organizationId: organization.id,
			update: false,
			delete: false,
			roles: none,
			clusters: {
				...none,
				resources: [{
					id: cluster.id,
					view: true,
					update: true,
					delete: false,
					instances: { ...none, view: true, update: true },
				}],
			},
		},
	}]);
});
