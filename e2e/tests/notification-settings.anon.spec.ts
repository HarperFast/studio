import { expect, test } from '@playwright/test';
import { organizationId, refusal, signedInCentralManager, upgradesOn } from './automaticUpgradesFixture';

const settingsPath = `/NotificationSettings/${organizationId}`;
const stored = {
	organizationId,
	emails: ['ops@example.test'],
	webhookUrl: null,
	webhookSecretSet: false,
	updatedAt: null,
};

test('an admin adds an address and a webhook, and sees the signing secret once', async ({ page }, testInfo) => {
	const bodies: unknown[] = [];
	await signedInCentralManager(page, 'admin');
	await upgradesOn(page);
	await page.route((url) => url.pathname === settingsPath, (route) => {
		if (route.request().method() === 'PUT') {
			bodies.push(route.request().postDataJSON());
			return route.fulfill({
				json: {
					organizationId,
					emails: ['ops@example.test', 'oncall@example.test'],
					webhookUrl: 'https://hooks.example.test/harper',
					webhookSecretSet: true,
					webhookSecret: 'whsec_Zml4dHVyZS1zZWNyZXQ=',
					updatedAt: '2026-12-14T15:00:00.000Z',
				},
			});
		}
		return route.fulfill({ json: stored });
	});

	await page.goto(`/#/${organizationId}/settings/notifications`);
	const sections = page.getByRole('navigation', { name: 'Organization sections' });
	await expect(sections.getByRole('link', { name: 'Notifications' })).toBeVisible();
	await expect(page.getByRole('list', { name: 'Extra email addresses' })).toContainText('ops@example.test');

	await page.getByLabel('Add an email address').fill('oncall@example.test');
	await page.getByRole('button', { name: 'Add' }).click();
	await page.getByLabel('Webhook URL').fill('https://hooks.example.test/harper');
	await page.screenshot({ path: testInfo.outputPath('notification-settings-form.png'), fullPage: true });
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByText('whsec_Zml4dHVyZS1zZWNyZXQ=')).toBeVisible();
	expect(bodies).toEqual([{
		emails: ['ops@example.test', 'oncall@example.test'],
		webhookUrl: 'https://hooks.example.test/harper',
	}]);
	await page.screenshot({ path: testInfo.outputPath('notification-settings-secret.png'), fullPage: true });
	await page.getByRole('button', { name: 'Done' }).click();
	// Not copied: closing it asks first, since Studio can't show it again.
	await page.getByRole('alertdialog', { name: 'Close without copying the secret?' }).getByRole('button', {
		name: 'Close it',
	}).click();
	await expect(page.getByText('whsec_Zml4dHVyZS1zZWNyZXQ=')).toHaveCount(0);
});

test("central manager's refusal is shown as it words it", async ({ page }) => {
	await signedInCentralManager(page, 'admin');
	await upgradesOn(page);
	await page.route((url) => url.pathname === settingsPath, (route) =>
		route.request().method() === 'PUT'
			? refusal(route, 400, 'The webhook URL must resolve only to public addresses')
			: route.fulfill({ json: stored }));

	await page.goto(`/#/${organizationId}/settings/notifications`);
	await page.getByLabel('Webhook URL').fill('https://10.0.0.8/hook');
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByRole('alert')).toContainText('The webhook URL must resolve only to public addresses');
});

test('a member cannot open the settings, and sets only their own email choice', async ({ page }, testInfo) => {
	const preferences: unknown[] = [];
	let chosen: boolean | null = null;
	await signedInCentralManager(page, 'member');
	await upgradesOn(page);
	await page.route(
		(url) => url.pathname === `/NotificationPreference/${organizationId}`,
		(route) => {
			if (route.request().method() === 'PUT') {
				preferences.push(route.request().postDataJSON());
				chosen = (route.request().postDataJSON() as { email: boolean }).email;
				return route.fulfill({ json: { organizationId, email: chosen, emailEnabled: chosen } });
			}
			return route.fulfill({ json: { organizationId, email: chosen, emailEnabled: chosen === true } });
		},
	);
	let settingsRead = false;
	await page.route((url) => url.pathname === settingsPath, (route) => {
		settingsRead = true;
		return route.fulfill({ json: stored });
	});

	await page.goto(`/#/${organizationId}/settings/notifications`);
	await expect(page.getByText('Only organization admins can change notification settings.')).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Organization sections' }).getByRole('link', { name: 'Settings' }))
		.toHaveCount(0);

	await page.goto('/#/notifications');
	const toggle = page.getByRole('switch', { name: "Email me Fixture's notices" });
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-checked', 'true');
	expect(preferences).toEqual([{ email: true }]);
	expect(settingsRead).toBe(false);
	await page.screenshot({ path: testInfo.outputPath('notifications-email-choice.png'), fullPage: true });
});
