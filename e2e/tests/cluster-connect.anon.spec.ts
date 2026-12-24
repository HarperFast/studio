import { expect, type Page, test } from '@playwright/test';
import { mockClusterHosts } from './mockClusterHosts';
import { clusterPath, mockSignedInStudio } from './mockStudio';

const usersPath = `${clusterPath}/config/users`;
const userCell = (page: Page, username: string) => page.getByRole('cell', { name: username, exact: true });

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('every visit to a cluster page connects through Fabric Connect, then reads the cluster directly', async ({ page }) => {
	const server = await mockClusterHosts(page);
	await page.goto(usersPath);
	await expect(userCell(page, 'cloud-admin')).toBeVisible();

	// The token opens the cluster to whoever holds it, so a reload fetches another instead of finding it stored.
	const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
	expect(stored).not.toMatch(/fixture-(operation|refresh)-token/);
	const connections = () => server.sentFor('create_authentication_tokens').length;
	const before = connections();
	await page.reload();
	await expect(userCell(page, 'cloud-admin')).toBeVisible();
	expect(connections()).toBeGreaterThan(before);
	for (const read of server.sentFor('list_users')) {
		expect(read).toMatchObject({ to: 'production', authorization: 'Bearer fixture-operation-token' });
	}
});

test('a token that expires is renewed, and the page carries on', async ({ page }) => {
	const users: Record<string, string> = { 'cloud-admin': 'fixture-password' };
	const server = await mockClusterHosts(page, { users });
	await page.goto(usersPath);
	await expect(userCell(page, 'cloud-admin')).toBeVisible();
	const connections = server.sentFor('create_authentication_tokens').length;

	server.token = 'fixture-operation-token-2';
	users.casey = 'fixture-password';
	await page.getByRole('button', { name: 'Refresh' }).click();
	await expect(userCell(page, 'casey')).toBeVisible();
	expect(server.sentFor('refresh_operation_token')[0]).toMatchObject({
		to: 'production',
		authorization: 'Bearer fixture-refresh-token',
	});
	expect(server.sentFor('create_authentication_tokens')).toHaveLength(connections);
});

test('a cluster the browser cannot reach connects through the proxy, and Disconnect forgets it', async ({ page }) => {
	const server = await mockClusterHosts(page, { reachable: false });
	await page.goto(clusterPath);
	await page.getByRole('button', { name: 'Fabric Connect', exact: true }).click();
	await expect(page.getByText('Connected via Fabric Connect')).toBeVisible();
	await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
	const offer = page.getByRole('heading', { name: 'Connect to this cluster' });
	await expect(offer).toBeVisible();
	await page.reload();
	await expect(offer).toBeVisible();

	expect(server.sentFor('create_authentication_tokens')).toHaveLength(1);
	// The proxy signs in as the cluster's own user, so a logout there has no session of this user's to end.
	expect(server.sentFor('logout')).toEqual([]);
});
