import { expect, type Page, test } from '@playwright/test';
import { account, currentUser } from './mockCentralManager';
import { mockClusterHosts } from './mockClusterHosts';
import { clusterPath, mockSignedInStudio } from './mockStudio';

/** A cluster just created: its only user is the account that setup signs in with, then replaces. */
async function mockNewCluster(page: Page) {
	// Central manager shows the setup account's password to an organization admin only.
	await page.route('**/User/current', route => route.fulfill(currentUser(account)));
	const users: Record<string, string> = { HDB_ADMIN: 'fixture-temp-password' };
	const server = await mockClusterHosts(page, { users });
	const [first, second] = server.cluster.instances;
	server.cluster = {
		...server.cluster,
		resetPassword: true,
		instances: [{ ...first, tempPassword: users.HDB_ADMIN }, second],
	};
	/** Whom the cluster had left each time central manager was told that setup is over. */
	const finishedWith: string[][] = [];
	await page.route('**/ResetPasswordUpdater/clu-fixture', route => {
		if (route.request().method() !== 'PATCH') {
			return route.fallback();
		}
		finishedWith.push(Object.keys(users));
		server.cluster = { ...server.cluster, resetPassword: false };
		return route.fulfill({ status: 204 });
	});
	return { server, finishedWith };
}

async function createAdmin(page: Page) {
	await page.getByLabel('Password', { exact: true }).fill('fixture-password');
	await page.getByLabel('Confirm Password').fill('fixture-password');
	await page.getByRole('button', { name: 'Create Admin User' }).click();
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('finishing setup replaces the setup account with your own, and opens the cluster signed in', async ({ page }) => {
	const { server, finishedWith } = await mockNewCluster(page);
	const ready = server.cluster;
	const [first, second] = ready.instances;
	server.cluster = { ...ready, status: 'PROVISIONING', instances: [first, { ...second, status: 'CLONING' }] };
	await page.goto(`${clusterPath}/starting-up`);
	await expect(page.getByRole('heading', { name: 'Here we go!' })).toBeVisible();
	server.cluster = ready;
	await page.getByRole('link', { name: 'Set Password on Production' }).click();
	await expect(page.getByRole('heading', { name: 'Create Admin User' })).toBeVisible();

	// If the overview still knew the old record, it would send the user back to the form, yet often end up here anyway.
	const visited = new Set<string>();
	page.on('framenavigated', frame => frame === page.mainFrame() && visited.add(new URL(frame.url()).hash));
	await createAdmin(page);
	await expect(page.getByText('Signed in directly')).toBeVisible();
	expect([...visited]).toEqual(['#/org-fixture/clu-fixture']);
	const own = { username: account.email, password: 'fixture-password' };
	expect(server.sentFor('login', 'add_user', 'drop_user')).toEqual([
		{ operation: 'login', username: 'HDB_ADMIN', password: 'fixture-temp-password' },
		{ operation: 'add_user', ...own, role: 'super_user', active: true },
		{ operation: 'login', ...own },
		{ operation: 'drop_user', username: 'HDB_ADMIN' },
	].map((operation) => ({ to: 'production', operation })));
	expect(finishedWith).toEqual([[account.email]]);
});

test('setup that fails at its last step finishes on a second try, with the admin it already created', async ({ page }) => {
	const { server, finishedWith } = await mockNewCluster(page);
	const title = 'Transaction was aborted while its commit was waiting on pre-commit work';
	await page.route(
		'**/ResetPasswordUpdater/clu-fixture',
		route =>
			route.fulfill({ status: 500, json: { type: 'error:ServerError', code: 'ServerError', title, status: 500 } }),
		{ times: 1 },
	);
	await page.goto(`${clusterPath}/finish-setup`);
	await createAdmin(page);
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: title })).toBeVisible();

	await createAdmin(page);
	await expect(page.getByText('Signed in directly')).toBeVisible();
	expect(server.sentFor('add_user')).toHaveLength(1);
	expect(finishedWith).toEqual([[account.email]]);
});
