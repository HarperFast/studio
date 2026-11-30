import { expect, test } from '@playwright/test';
import { appSignInMarker, rememberAppSignIn } from './signInMarkers';

const role = (name: string) => ({ organizationName: name, role: 'owner', permission: { super_user: true } });
const user = {
	id: 'usr-menu',
	firstname: 'Alex',
	lastname: 'User',
	email: 'alex@example.test',
	roles: {
		'org-a': role('Alpha'),
		'org-b': role('Beta'),
		'org-locked': { ...role('Locked'), oauthProviders: [{ name: 'SSO', oauthConfigId: 'oauth-test' }] },
	},
};

test.beforeEach(async ({ page }) => {
	await page.route('**/*', route =>
		['fetch', 'xhr'].includes(route.request().resourceType())
			? route.fulfill({ status: 404, json: { error: 'Unmocked test request' } })
			: route.continue());
	await rememberAppSignIn(page);
	await page.route('**/User/current', route => route.fulfill({ json: user }));
	await page.route('**/Organization/*', route => {
		const id = route.request().url().split('/').at(-1)!;
		return route.fulfill({
			json: {
				id,
				name: id === 'org-a' ? 'Alpha' : 'Beta',
				clusters: [{
					id: `clu-${id}`,
					name: 'Production',
					organizationId: id,
					status: 'RUNNING',
					fqdn: 'example.test',
				}],
			},
		});
	});
	await page.route(
		'**/Cluster/*',
		route =>
			route.fulfill({
				json: { id: 'clu-org-a', name: 'Production', organizationId: 'org-a', status: 'RUNNING', instances: [] },
			}),
	);
	await page.route('**/Region/**', route => route.fulfill({ json: [] }));
	await page.route('**/SystemStatus/**', route => route.fulfill({ json: [] }));
	await page.routeWebSocket('**/*', socket => socket.close());
});

test('sidebar switches to the organization root from a cluster, and excludes locked memberships', async ({ page }) => {
	await page.goto('/#/org-a/clu-org-a');
	await page.getByRole('button', { name: 'Switch organization, current: Alpha' }).click();
	await expect(page.getByRole('menuitem', { name: 'Locked', exact: true })).toHaveCount(0);
	await page.getByRole('menuitem', { name: 'Beta', exact: true }).click();
	await expect(page).toHaveURL(/#\/org-b$/);
	await expect(page.getByRole('button', { name: 'Switch organization, current: Beta' })).toBeVisible();
});

test('account menu groups profile, organization switching, appearance and sign out', async ({ page }) => {
	await page.goto('/#/org-a');
	await page.getByRole('button', { name: 'Account menu' }).click();
	await expect(page.getByRole('menuitem', { name: 'Profile', exact: true })).toHaveAttribute('href', '/#/profile');
	await page.getByRole('menuitem', { name: 'Switch organization', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Beta', exact: true }).click();
	await expect(page).toHaveURL(/#\/org-b$/);
	await page.getByRole('button', { name: 'Account menu' }).click();
	await page.getByRole('menuitem', { name: 'Appearance', exact: true }).click();
	await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
	await expect(page.locator('html')).toHaveClass(/dark/);
	await page.reload();
	await expect(page.locator('html')).toHaveClass(/dark/);
	await page.getByRole('button', { name: 'Account menu' }).click();
	await page.getByRole('menuitem', { name: 'Appearance', exact: true }).click();
	await page.getByRole('menuitemradio', { name: 'Light', exact: true }).click();
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	let signedOut = false;
	await page.route(/\/Logout\/?$/, route => {
		expect(route.request().method()).toBe('POST');
		signedOut = true;
		return route.fulfill({ json: {} });
	});

	await page.getByRole('button', { name: 'Account menu' }).click();
	await page.getByRole('menuitem', { name: 'Sign Out', exact: true }).click();
	await expect(page).toHaveURL(/#\/sign-in/);
	expect(signedOut).toBe(true);
	expect(await page.evaluate((key) => localStorage.getItem(key), appSignInMarker)).toBeNull();
});

test.describe('with the one record releases before v2.199.0 kept every sign-in in', () => {
	const legacyRecord = 'Studio:PotentiallyAuthenticated';

	test('stays signed in on the sign-in it holds, and deletes it', async ({ page }) => {
		// Top frame only: the page opens same-origin `about:blank` frames after its load has moved the record, and
		// seeding again in each would delete the marker it wrote and bring the record back. The record's value differs
		// from `rememberAppSignIn`'s, so the marker read back can only have come from the record.
		await page.addInitScript(({ marker, legacy }) => {
			if (window === window.top) {
				localStorage.removeItem(marker);
				localStorage.setItem(legacy, JSON.stringify({ OverallAppSignIn: 'legacy-fixture' }));
			}
		}, { marker: appSignInMarker, legacy: legacyRecord });

		await page.goto('/#/org-a');

		await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
		expect(await page.evaluate((key) => localStorage.getItem(key), appSignInMarker)).toBe('legacy-fixture');
		expect(await page.evaluate((key) => localStorage.getItem(key), legacyRecord)).toBeNull();
	});

	test('signs out of a server only it holds a sign-in to', async ({ page }) => {
		const oldTabSignIn = 'https://ins-old.example.test:9925/';
		const instanceRequests: string[] = [];
		await page.route(/ins-old\.example\.test/, route => {
			instanceRequests.push(`${route.request().method()} ${route.request().postData() ?? ''}`);
			return route.fulfill({
				json: { message: 'ok' },
				headers: {
					'Access-Control-Allow-Origin': route.request().headers()['origin'] ?? '*',
					'Access-Control-Allow-Credentials': 'true',
					'Access-Control-Allow-Headers': 'content-type',
				},
			});
		});
		await page.route(/\/Logout\/?$/, route => route.fulfill({ json: {} }));
		await page.addInitScript(({ legacy, url }) => {
			if (window === window.top) {
				localStorage.setItem(legacy, JSON.stringify({ OverallAppSignIn: 'fixture', 'ins-old': url }));
			}
		}, { legacy: legacyRecord, url: oldTabSignIn });
		await page.goto('/#/org-a');
		await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();

		await page.getByRole('button', { name: 'Account menu' }).click();
		await page.getByRole('menuitem', { name: 'Sign Out', exact: true }).click();

		await expect(page).toHaveURL(/#\/sign-in/);
		expect(instanceRequests).toContain('POST {"operation":"logout"}');
	});
});

test('account controls remain reachable on a narrow screen with keyboard focus return', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/#/org-a');
	const trigger = page.getByRole('button', { name: 'Account menu' });
	await trigger.focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('menuitem', { name: 'Sign Out', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('staff sees the cached name when visiting a non-membership organization', async ({ page }) => {
	await page.route('**/User/current', route =>
		route.fulfill({
			json: {
				...user,
				fabricRole: 'fabric_admin',
				staffPermissions: ['org:read', 'cluster:read'],
				roles: { 'org-b': role('Beta') },
			},
		}));
	await page.goto('/#/org-a');
	await expect(page.getByRole('button', { name: 'Switch organization, current: Alpha' })).toBeVisible();
	await page.getByRole('button', { name: 'Account menu' }).click();
	await page.getByRole('menuitem', { name: 'Switch organization', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Beta', exact: true }).click();
	await expect(page).toHaveURL(/#\/org-b$/);
});
