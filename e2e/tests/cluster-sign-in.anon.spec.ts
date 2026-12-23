import { expect, test } from '@playwright/test';
import { currentUser, member } from './mockCentralManager';
import { mockClusterHosts } from './mockClusterHosts';
import { clusterPath, mockSignedInStudio } from './mockStudio';

test.beforeEach(({ page }) => mockSignedInStudio(page));

test("a member who can't use Fabric Connect signs in with the cluster's own password, back to the page they opened", async ({ page }) => {
	const viewer = member('viewer', { clusters: { view: true } });
	await page.route('**/User/current', route => route.fulfill(currentUser(viewer)));
	const server = await mockClusterHosts(page, { users: { casey: 'fixture-password' } });
	await page.goto(`${clusterPath}/config/users`);
	await expect(page.getByRole('heading', { name: 'Sign in to Harper Cluster' })).toBeVisible();

	await page.getByLabel('Username').fill('casey');
	await page.getByLabel('Password', { exact: true }).fill('wrong-password');
	await page.getByRole('button', { name: 'Sign In' }).click();
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Login failed' })).toBeVisible();

	await page.getByLabel('Password', { exact: true }).fill('fixture-password');
	await page.getByRole('button', { name: 'Sign In' }).click();
	const ownRow = page.getByRole('cell', { name: 'casey', exact: true });
	await expect(ownRow).toBeVisible();

	await page.reload();
	await expect(ownRow).toBeVisible();
	// The session cookie is all it takes: no token from Fabric Connect, and no password kept or sent again.
	expect(server.sent.filter(({ to, authorization }) => to !== 'production' || authorization)).toEqual([]);
	expect(server.sentFor('login')).toEqual(['wrong-password', 'fixture-password'].map((password) => ({
		to: 'production',
		operation: { operation: 'login', username: 'casey', password },
	})));
	expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('fixture-password');
});
