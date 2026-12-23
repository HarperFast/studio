import { expect, test } from '@playwright/test';
import { account, centralManager, instances, instancesPath, signIn } from './mockCentralManager';
import { rememberAppSignIn } from './signInMarkers';

test('a tab left open past the end of its session asks for a sign-in, then goes back to its page', async ({ page }) => {
	const server = centralManager({ signedIn: true });
	await server.serve(page);
	await rememberAppSignIn(page);
	await page.clock.install();
	await page.goto(`/#${instancesPath}`);
	await expect(instances(page)).toContainText('ins-one');
	server.signedIn = false;
	await expect(async () => {
		await page.clock.fastForward('00:10');
		await expect(page.getByLabel('Email')).toBeVisible({ timeout: 1_000 });
	}).toPass();
	await signIn(page);
	await expect(instances(page)).toContainText('ins-one');
});

test('signing out in one tab signs the other out too, and a new sign-in there goes back to its page', async ({ context, page }) => {
	const server = centralManager({ signedIn: true });
	await server.serve(page);
	await rememberAppSignIn(page);
	await page.goto(`/#${instancesPath}`);
	// A page that never polls: only word from the first tab can sign it out.
	const other = await context.newPage();
	await server.serve(other);
	await other.goto('/#/profile');
	await expect(other.getByLabel('First Name')).toHaveValue(account.firstname);
	await page.getByRole('button', { name: 'Account menu' }).click();
	await page.getByRole('menuitem', { name: 'Sign Out', exact: true }).click();
	await expect(other.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
	expect(server.writes).toEqual([{ request: 'POST /Logout/', body: null }]);
	await signIn(other);
	await expect(other.getByLabel('First Name')).toHaveValue(account.firstname);
});
