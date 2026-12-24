import { expect, test } from '@playwright/test';
import { account, currentUser } from './mockCentralManager';
import { mockClusterHosts } from './mockClusterHosts';
import { clusterPath, mockSignedInStudio } from './mockStudio';

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('signing out of one instance signs out of the cluster too, and keeps the other instance', async ({ page }) => {
	const server = await mockClusterHosts(page, { signedIn: true });
	await page.goto(`${clusterPath}/instances`);
	await page.getByRole('button', { name: 'Sign out from node-a instance' }).click();
	await expect(page.getByRole('link', { name: 'Sign in to node-a instance' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Go to node-b instance' })).toBeVisible();

	// The cluster's address can lead to node-a, whose session is over.
	await page.getByRole('link', { name: 'Overview', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Connect to this cluster' })).toBeVisible();
	await expect.poll(server.openSessions).not.toContain('node-a');
	expect(server.openSessions()).toContain('node-b');
});

test('restarting an instance in safe mode explains what that means, and sends nothing until confirmed', async ({ page }) => {
	await page.route('**/User/current', route => route.fulfill(currentUser(account)));
	const server = await mockClusterHosts(page);
	const restarts: unknown[] = [];
	await page.route('**/HDBInstance/ins-a/container/restart', route => {
		if (route.request().method() !== 'POST') {
			return route.fallback();
		}
		restarts.push(route.request().postDataJSON());
		const [first, second] = server.cluster.instances;
		server.cluster = { ...server.cluster, instances: [{ ...first, status: 'RESTARTING' }, second] };
		return route.fulfill({
			json: {
				instanceId: 'ins-a',
				action: 'restart',
				status: 'RESTARTING',
				message: 'Container restart started. Poll instance status for progress.',
			},
		});
	});
	await page.goto(`${clusterPath}/instances`);
	const instance = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'node-a' }) });
	const dialog = page.getByRole('dialog', { name: 'Restart node-a in safe mode?' });
	const choose = async () => {
		await instance.getByRole('button', { name: 'Instance options' }).click();
		await page.getByRole('menuitem', { name: 'Restart in safe mode' }).click();
		await expect(dialog).toContainText('without loading your applications or components');
	};
	await choose();
	expect(restarts).toEqual([]);
	await dialog.getByRole('button', { name: 'Cancel' }).click();

	await choose();
	await dialog.getByRole('button', { name: 'Restart in safe mode' }).click();
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'node-a is restarting in safe mode.' }))
		.toBeVisible();
	await expect(instance.getByText('Restarting', { exact: true })).toBeVisible();
	expect(restarts).toEqual([{ safeMode: true }]);
});
