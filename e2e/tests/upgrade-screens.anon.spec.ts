import { expect, type Page, test, type TestInfo } from '@playwright/test';
import { clusterId, organizationId, signedInCentralManager, upgradesOn } from './automaticUpgradesFixture';

// Each customer screen for automatic upgrades and notices, from a mocked central manager, at a desktop and a narrow
// width: columns keep their gutters, and no raw ID reaches the page.
const WIDTHS = [
	{ name: 'desktop', width: 1280, height: 900 },
	{ name: 'narrow', width: 390, height: 844 },
] as const;
const RAW_ID = /\b(org|clu|cup|cyc|usr|onot)-[a-z0-9]/;

const nextCycle = {
	id: 'cyc-fixture-2026-12',
	status: 'production',
	noticeAt: '2026-12-01T15:00:00.000Z',
	stageAt: '2026-12-08T15:00:00.000Z',
	productionAt: '2026-12-10T15:00:00.000Z',
	pins: { 5: '5.6.2' },
	hold: null,
	moved: { productionAt: { from: '2026-12-11T15:00:00.000Z', to: '2026-12-10T15:00:00.000Z' } },
};
const row = (overrides: Record<string, unknown>) => ({
	id: 'cup-1',
	clusterId: 'clu-stage',
	organizationId,
	cycleId: nextCycle.id,
	role: 'stage',
	source: 'scheduled',
	fromVersion: '5.6.1',
	toVersion: '5.6.2',
	status: 'done',
	scheduledAt: '2026-12-08T15:00:00.000Z',
	startedAt: '2026-12-08T15:00:05.000Z',
	finishedAt: '2026-12-08T15:21:00.000Z',
	reason: null,
	...overrides,
});
const cycleRows = [
	row({}),
	row({
		id: 'cup-2',
		clusterId: 'clu-prod',
		role: 'production',
		status: 'failed',
		scheduledAt: nextCycle.productionAt,
		startedAt: '2026-12-10T15:00:04.000Z',
		finishedAt: '2026-12-10T15:31:00.000Z',
		reason: 'An application did not load on the new build; Harper staff are looking at it.',
	}),
	row({
		id: 'cup-3',
		clusterId: 'clu-retired',
		role: 'production',
		status: 'skipped',
		scheduledAt: nextCycle.productionAt,
		startedAt: null,
		finishedAt: null,
		reason: "Its stage cluster's upgrade had not finished.",
	}),
];

async function shoot(page: Page, testInfo: TestInfo, name: string, ready: () => Promise<void>) {
	for (const { name: width, ...size } of WIDTHS) {
		await page.setViewportSize(size);
		await ready();
		// The page's own content, its dialogs and the banner; not the dev build's router devtools.
		const shown = await page.locator('main, [role="dialog"], [role="alertdialog"], [data-notification-banner]')
			.allInnerTexts();
		expect(shown.join('\n')).not.toMatch(RAW_ID);
		// A full-page capture draws fixed chrome where the page is scrolled to.
		await page.evaluate(() => window.scrollTo(0, 0));
		await page.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`), fullPage: true });
	}
}

async function upgradeServer(page: Page) {
	await upgradesOn(page, {
		noticeLeadBusinessDays: 5,
		productionGapDays: 2,
		nextCycle,
		upcoming: [
			{
				month: '2026-12',
				noticeAt: nextCycle.noticeAt,
				stageAt: nextCycle.stageAt,
				productionAt: nextCycle.productionAt,
			},
			{ month: '2027-01', skipReason: 'A blackout covers the stage day for the rest of the month.' },
			{
				month: '2027-02',
				noticeAt: '2027-02-02T15:00:00.000Z',
				stageAt: '2027-02-09T15:00:00.000Z',
				productionAt: '2027-02-11T15:00:00.000Z',
			},
		],
		blackouts: [{ startsAt: '2026-12-24T00:00:00.000Z', endsAt: '2027-01-04T00:00:00.000Z' }],
	});
	await page.route((url) => url.pathname === '/UpgradeCycle/', (route) =>
		route.fulfill({
			json: [{
				...nextCycle,
				organizationId,
				month: '2026-12',
				kind: null,
				pinnedAt: '2026-12-08T15:00:00.000Z',
				skipReason: null,
				clusters: cycleRows,
			}],
		}));
	await page.route((url) => url.pathname === '/OrganizationLink/', (route) =>
		route.fulfill({
			json: [
				{
					id: 'link-1',
					organizationId: 'org-labs',
					organizationName: 'Fixture Labs',
					createdAt: '2026-11-01T00:00:00Z',
				},
				{ id: 'link-2', organizationId: 'org-gone', organizationName: null, createdAt: '2026-11-02T00:00:00Z' },
			],
		}));
}

test('the Upgrades page, Upgrade History and Stage Link', async ({ page }, testInfo) => {
	await signedInCentralManager(page, 'admin');
	await upgradeServer(page);
	await page.route((url) => url.pathname === `/Cluster/${clusterId}/upgrades`, (route) =>
		route.fulfill({
			json: [
				row({ status: 'failed', source: 'emergency', role: null, fromVersion: '5.6.2', toVersion: '5.6.3' }),
				row({
					id: 'cup-9',
					status: 'skipped',
					startedAt: null,
					finishedAt: null,
					reason: 'The cluster was not running.',
				}),
				row({ id: 'cup-8', fromVersion: '5.6.0', toVersion: '5.6.1', scheduledAt: '2026-11-10T15:00:00.000Z' }),
			],
		}));
	await page.route((url) => url.pathname === `/Cluster/${clusterId}/linkedClusters`, (route) =>
		route.fulfill({
			json: {
				production: { id: 'clu-prod', name: 'Production', organizationId, organizationName: 'Fixture' },
				stage: null,
			},
		}));
	await page.route((url) => url.pathname === `/Cluster/${clusterId}/linkableClusters`, (route) =>
		route.fulfill({
			json: [
				{ id: 'clu-prod', name: 'Production', organizationId, organizationName: 'Fixture', available: true },
				{
					id: 'clu-labs',
					name: 'Labs Production',
					organizationId: 'org-labs',
					organizationName: 'Fixture Labs',
					available: true,
				},
				{
					id: 'clu-busy',
					name: 'Labs Preview',
					organizationId: 'org-labs',
					organizationName: 'Fixture Labs',
					available: false,
				},
			],
		}));

	await page.goto(`/#/${organizationId}/upgrades`);
	const clusters = page.getByRole('table', { name: 'Clusters in this upgrade' });
	await shoot(page, testInfo, 'upgrades', async () => {
		await expect(clusters).toContainText('Was scheduled');
		await expect(page.getByRole('list', { name: 'Linked organizations' })).toContainText('Fixture Labs');
	});
	await expect(clusters).toContainText('Stayed on 5.6.1');
	await expect(page.getByText(/2 working days \(Monday to Thursday\) later/)).toBeVisible();

	await page.goto(`/#/${organizationId}/${clusterId}/upgrades`);
	await shoot(page, testInfo, 'upgrade-history', async () => {
		await expect(page.getByRole('table', { name: 'Upgrade history' })).toContainText('Target 5.6.3');
	});

	await page.goto(`/#/${organizationId}/${clusterId}/stage-link`);
	await shoot(page, testInfo, 'stage-link', async () => {
		await expect(page.getByRole('region', { name: 'Current stage link' })).toContainText('Staging upgrades before');
	});
	await page.getByLabel('Production cluster this cluster upgrades before').selectOption('clu-labs');
	await page.getByRole('button', { name: 'Save' }).click();
	await shoot(page, testInfo, 'stage-link-confirm', async () => {
		await expect(page.getByRole('alertdialog', { name: 'Replace the stage link?' })).toBeVisible();
	});
});

const notices = [
	{
		id: 'onot-cycle',
		organizationId,
		clusterId: null,
		type: 'upgrade',
		title: 'Automatic Harper upgrade',
		message: 'Stage clusters upgrade on 2026-12-08 15:00 UTC.\nProduction clusters upgrade on 2026-12-10 15:00 UTC.',
		url: null,
		startAt: '2026-12-01T15:00:00Z',
		endAt: null,
		source: 'upgrade-cycle',
		timeline: [
			{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Your clusters upgrade to Harper 5.6.2.' },
			{ key: 'stage', at: '2026-12-08T15:00:00Z', message: 'Staging started upgrading.' },
			{
				key: 'cluster-failed:clu-prod',
				at: '2026-12-10T15:31:00Z',
				message: 'Production did not upgrade: an application did not load on the new build.',
			},
		],
		createdAt: '2026-12-01T15:00:00Z',
		updatedAt: '2026-12-10T15:31:00Z',
	},
];

test('the bell, the notifications page and notification delivery', async ({ page }, testInfo) => {
	await signedInCentralManager(page, 'admin');
	await upgradesOn(page);
	await page.route((url) => url.pathname === '/OrganizationNotification/', (route) => route.fulfill({ json: notices }));
	await page.route(
		(url) => url.pathname === `/NotificationPreference/${organizationId}`,
		(route) => route.fulfill({ json: { organizationId, email: null, emailEnabled: true } }),
	);
	await page.route(
		(url) => url.pathname === `/NotificationSettings/${organizationId}`,
		(route) =>
			route.fulfill({
				json: {
					organizationId,
					emails: ['ops@example.test', 'release-announcements-for-a-long-team-name@example.test'],
					webhookUrl: 'https://hooks.example.test/harper/notices',
					webhookSecretSet: true,
					updatedAt: '2026-12-14T15:00:00.000Z',
				},
			}),
	);

	await page.goto(`/#/${organizationId}`);
	const bell = page.getByRole('button', { name: /^Notifications/ });
	await shoot(page, testInfo, 'bell-open', async () => {
		// Opened again at each width: the panel places itself under the bell as it opens.
		if (await page.getByRole('dialog', { name: 'Notifications' }).isVisible()) { await page.keyboard.press('Escape'); }
		await bell.click();
		await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('1 cluster did not upgrade.');
	});
	await page.keyboard.press('Escape');

	await page.goto('/#/notifications');
	await shoot(page, testInfo, 'notifications', async () => {
		await expect(page.getByRole('list', { name: 'Timeline' })).toContainText('Upgrade failed:');
	});

	await page.goto(`/#/${organizationId}/settings/notifications`);
	await page.getByLabel('Add an email address').fill('oncall@example.test');
	await page.getByRole('button', { name: 'Save' }).click();
	await shoot(page, testInfo, 'notification-delivery', async () => {
		await expect(page.getByText("oncall@example.test isn't added yet")).toBeVisible();
	});
	await page.getByLabel('Add an email address').fill('');
	await page.getByLabel('Webhook URL').fill('');
	await page.getByRole('button', { name: 'Save' }).click();
	await shoot(page, testInfo, 'notification-delivery-confirm', async () => {
		await expect(page.getByRole('alertdialog', { name: 'Remove the webhook?' })).toBeVisible();
	});
});
