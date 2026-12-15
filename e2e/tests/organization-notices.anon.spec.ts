import { expect, test, type WebSocketRoute } from '@playwright/test';
import { organizationId, signedInCentralManager, upgradesOn } from './automaticUpgradesFixture';

const steps = [
	{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Your clusters upgrade to 5.6.2 on December 8.' },
	{
		key: 'cluster-failed:clu-stage',
		at: '2026-12-08T15:20:00Z',
		message: 'The stage upgrade of Staging failed; Harper staff are looking at it.',
	},
];

const cycleNotice = (stepCount: number) => ({
	id: 'onot-cycle',
	organizationId,
	clusterId: null,
	type: 'upgrade',
	title: 'Automatic Harper upgrade',
	message:
		'Stage clusters upgrade on 2026-12-08 15:00 UTC.\nProduction clusters upgrade on 2026-12-10 15:00 UTC, one at a time.',
	url: null,
	startAt: '2026-12-01T15:00:00Z',
	endAt: null,
	source: 'upgrade-cycle',
	timeline: steps.slice(0, stepCount),
	createdAt: '2026-12-01T15:00:00Z',
	updatedAt: steps[stepCount - 1].at,
});

test(
	'an organization notice reaches the bell, updates live, and shows again when it gains a step',
	async ({ page }, testInfo) => {
		let stepCount = 1;
		const sockets: WebSocketRoute[] = [];
		await signedInCentralManager(page, 'member');
		await upgradesOn(page);
		await page.route(
			(url) => url.pathname === '/OrganizationNotification/',
			(route) => route.fulfill({ json: [cycleNotice(stepCount)] }),
		);
		await page.routeWebSocket(
			(url) =>
				url.pathname === '/OrganizationNotification/' && url.searchParams.get('organizationId') === organizationId,
			(socket) => {
				sockets.push(socket);
			},
		);

		await page.goto('/#/');
		const bell = page.getByRole('button', { name: 'Notifications (1 not dismissed)' });
		await expect(bell).toBeVisible();
		await expect(page.getByRole('region', { name: 'System notifications' })).toContainText(
			'Fixture: Automatic Harper upgrade Your clusters upgrade to 5.6.2 on December 8.',
		);

		await bell.click();
		const panel = page.getByRole('dialog', { name: 'Notifications' });
		await expect(panel).toContainText('Automatic Harper upgrade');
		await page.screenshot({ path: testInfo.outputPath('bell-organization-notice.png') });
		await panel.getByRole('button', { name: 'Dismiss: Automatic Harper upgrade' }).click();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
		await expect(page.getByRole('region', { name: 'System notifications' })).toHaveCount(0);

		// The cycle gains a failed step: central manager sends the change over the socket. (A dev build mounts effects
		// twice, so the live socket is the last one opened.)
		expect(sockets.length).toBeGreaterThan(0);
		stepCount = 2;
		sockets.at(-1)!.send(JSON.stringify({ type: 'put', id: 'onot-cycle', value: cycleNotice(2) }));

		await expect(page.getByRole('button', { name: 'Notifications (1 not dismissed)' })).toBeVisible();
		// The failed step gives the notice the failure severity, said in words.
		const banner = page.getByRole('region', { name: 'System notifications' });
		await expect(banner).toContainText('1 cluster did not upgrade. The stage upgrade of Staging failed');
		await expect(banner).toHaveAttribute('aria-live', 'assertive');
		await page.screenshot({ path: testInfo.outputPath('bell-new-step.png'), fullPage: true });
	},
);

test('the notifications page shows the cycle as one notice with its timeline', async ({ page }, testInfo) => {
	await signedInCentralManager(page, 'member');
	await upgradesOn(page);
	await page.route(
		(url) => url.pathname === '/OrganizationNotification/',
		(route) => route.fulfill({ json: [cycleNotice(2)] }),
	);

	await page.goto('/#/notifications');
	const timeline = page.getByRole('list', { name: 'Timeline' });
	await expect(timeline.getByRole('listitem')).toHaveCount(2);
	await expect(timeline).toContainText('The stage upgrade of Staging failed');
	await page.screenshot({ path: testInfo.outputPath('notifications-timeline.png'), fullPage: true });

	// CM's notice email links here and sends readers on to the Upgrades page.
	await page.getByRole('link', { name: /^View details/ }).first().click();
	await expect(page).toHaveURL(new RegExp(`#/${organizationId}/upgrades$`));
	await expect(page.getByRole('heading', { name: 'Upgrades', level: 2 })).toBeVisible();
});

test("a cycle notice stays out of the bell and the banner while the organization's upgrades are off", async ({ page }) => {
	await signedInCentralManager(page, 'member');
	await page.route(
		(url) => url.pathname === '/OrganizationNotification/',
		(route) => route.fulfill({ json: [cycleNotice(2)] }),
	);

	await page.goto('/#/notifications');
	await expect(page.getByRole('list', { name: 'Timeline' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
	await expect(page.getByRole('region', { name: 'System notifications' })).toHaveCount(0);
});

test('the bell opens by keyboard, tabs through its panel and on to the page, and Escape returns to it', async ({ page }) => {
	await signedInCentralManager(page, 'member');
	await upgradesOn(page);
	await page.route(
		(url) => url.pathname === '/OrganizationNotification/',
		(route) => route.fulfill({ json: [cycleNotice(2)] }),
	);

	await page.goto('/#/');
	const bell = page.getByRole('button', { name: 'Notifications (1 not dismissed)' });
	await bell.focus();
	await page.keyboard.press('Enter');
	const panel = page.getByRole('dialog', { name: 'Notifications' });
	await expect(panel.getByRole('link', { name: 'View all notifications' })).toBeVisible();

	// In order after the bell: the notice's link, its Dismiss, then "View all notifications".
	await page.keyboard.press('Tab');
	await expect(panel.getByRole('link', { name: 'View details: Automatic Harper upgrade' })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(panel.getByRole('button', { name: 'Dismiss: Automatic Harper upgrade' })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(panel.getByRole('link', { name: 'View all notifications' })).toBeFocused();
	// The next Tab leaves the panel for the page instead of wrapping back into it.
	await page.keyboard.press('Tab');
	await expect.poll(() => panel.evaluate((element) => element.contains(document.activeElement))).toBe(false);
	await page.keyboard.press('Shift+Tab');
	await expect(panel.getByRole('link', { name: 'View all notifications' })).toBeFocused();

	await page.keyboard.press('Escape');
	await expect(panel).toBeHidden();
	await expect(bell).toBeFocused();
});
