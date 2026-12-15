import { expect, type Page, test } from '@playwright/test';
import { clusterId, organizationId, refusal, signedInCentralManager, upgradesOn } from './automaticUpgradesFixture';

const nextCycle = {
	id: 'cyc-fixture-2026-12',
	status: 'notified',
	noticeAt: '2026-12-01T15:00:00.000Z',
	stageAt: '2026-12-08T15:00:00.000Z',
	productionAt: '2026-12-10T15:00:00.000Z',
	pins: null,
	hold: null,
	moved: null,
};
const upcoming = [
	{ month: '2026-12', noticeAt: nextCycle.noticeAt, stageAt: nextCycle.stageAt, productionAt: nextCycle.productionAt },
	{ month: '2027-01', skipReason: 'A blackout covers this month.' },
];

async function serveCycle(page: Page) {
	await page.route((url) => url.pathname === '/UpgradeCycle/', (route) =>
		route.fulfill({
			json: [{
				...nextCycle,
				organizationId,
				month: '2026-12',
				kind: null,
				pinnedAt: null,
				skipReason: null,
				clusters: [
					{
						id: 'cup-1',
						clusterId: 'clu-stage',
						organizationId,
						cycleId: nextCycle.id,
						role: 'stage',
						source: 'scheduled',
						fromVersion: '5.6.1',
						toVersion: null,
						status: 'planned',
						scheduledAt: nextCycle.stageAt,
						startedAt: null,
						finishedAt: null,
						reason: null,
					},
					{
						id: 'cup-2',
						clusterId: 'clu-prod',
						organizationId,
						cycleId: nextCycle.id,
						role: 'production',
						source: 'scheduled',
						fromVersion: '5.6.1',
						toVersion: null,
						status: 'planned',
						scheduledAt: nextCycle.productionAt,
						startedAt: null,
						finishedAt: null,
						reason: null,
					},
				],
			}],
		}));
	await page.route(
		(url) => url.pathname === '/OrganizationLink/',
		(route) =>
			route.fulfill({
				json: [{
					id: 'org-fixture:org-labs',
					organizationId: 'org-labs',
					organizationName: 'Fixture Labs',
					createdAt: '2026-11-01T00:00:00Z',
				}],
			}),
	);
}

test('a member sees the Upgrades page read-only', async ({ page }, testInfo) => {
	await signedInCentralManager(page, 'member');
	await upgradesOn(page, { nextCycle, upcoming });
	await serveCycle(page);

	await page.goto(`/#/${organizationId}`);
	await page.getByRole('navigation', { name: 'Organization sections' }).getByRole('link', { name: 'Upgrades' }).click();
	await expect(page.getByRole('heading', { name: 'Upgrades', level: 2 })).toBeVisible();
	await expect(page.getByText(/the second Tuesday of each month, 15:00 UTC/)).toBeVisible();
	const clusters = page.getByRole('table', { name: 'Clusters in this upgrade' });
	await expect(clusters).toContainText('Staging');
	await expect(clusters).toContainText('Production');
	await expect(page.getByRole('table', { name: 'Upcoming upgrades' })).toContainText(
		'Skipped: A blackout covers this month.',
	);
	await expect(page.getByRole('list', { name: 'Linked organizations' })).toContainText('Fixture Labs');
	await expect(page.getByText(/needs permission to manage this organization's upgrades/)).toBeVisible();
	await expect(page.getByRole('button', { name: /Move the/ })).toHaveCount(0);
	await page.screenshot({ path: testInfo.outputPath('upgrades-member.png'), fullPage: true });
});

test('an admin moves a date earlier, and a later date is refused plainly', async ({ page }, testInfo) => {
	const bodies: unknown[] = [];
	await signedInCentralManager(page, 'admin');
	await upgradesOn(page, { nextCycle, upcoming });
	await serveCycle(page);
	await page.route((url) => url.pathname === `/UpgradeCycle/${nextCycle.id}`, (route) => {
		if (route.request().method() !== 'PATCH') { return route.fallback(); }
		const body = route.request().postDataJSON() as { stageAt?: string; productionAt?: string };
		bodies.push(body);
		return body.productionAt
			? refusal(route, 400, "A date can move earlier only, never later than the slot's 2026-12-10T15:00:00.000Z")
			: route.fulfill({ json: { ...nextCycle, stageAt: body.stageAt } });
	});

	await page.goto(`/#/${organizationId}/upgrades`);
	await page.getByRole('button', { name: 'Move the stage date earlier' }).click();
	await page.getByLabel('New stage date (UTC)').fill('2026-12-07T16:00');
	await page.getByRole('button', { name: 'Move', exact: true }).click();
	const confirm = page.getByRole('alertdialog', { name: 'Move the stage upgrade earlier?' });
	await expect(confirm).toContainText('Tue, Dec 8, 2026, 15:00 UTC');
	await expect(confirm).toContainText('Mon, Dec 7, 2026, 16:00 UTC');
	await confirm.getByRole('button', { name: 'Move the stage date' }).click();
	await expect(page.getByLabel('New stage date (UTC)')).toHaveCount(0);

	await page.getByRole('button', { name: 'Move the production date earlier' }).click();
	await page.getByLabel('New production date (UTC)').fill('2026-12-11T15:00');
	await page.getByRole('button', { name: 'Move', exact: true }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Move the production date' }).click();
	await expect(page.getByRole('alert')).toContainText("A date can move earlier only, never later than the slot's");
	expect(bodies).toEqual([{ stageAt: '2026-12-07T16:00:00.000Z' }, { productionAt: '2026-12-11T15:00:00.000Z' }]);
	await page.screenshot({ path: testInfo.outputPath('upgrades-refusal.png'), fullPage: true });
});

test('an admin on the conservative track turns the hold on, and sees when the cycle already chose', async ({ page }) => {
	const bodies: unknown[] = [];
	await signedInCentralManager(page, 'admin');
	await upgradesOn(page, {
		track: 'conservative',
		slot: { week: 4, weekday: 3, startHourUtc: 16, offHours: false },
		hold: { on: false },
		nextCycle: { ...nextCycle, status: 'stage', pins: { 5: '5.5.9' }, hold: { on: false, minors: null } },
		upcoming,
	});
	await serveCycle(page);
	await page.route((url) => url.pathname === `/UpgradeSchedule/${organizationId}`, (route) => {
		bodies.push(route.request().postDataJSON());
		return route.fulfill({ json: { organizationId, hold: { on: true } } });
	});

	await page.goto(`/#/${organizationId}/upgrades`);
	await expect(page.getByText(/already chose its build, with this off/)).toBeVisible();
	await page.getByRole('switch', { name: 'Stay on your current minor version' }).click();
	await expect.poll(() => bodies).toEqual([{ hold: true }]);
});

test(
	"a cluster's upgrade history and its stage link to a linked organization's cluster",
	async ({ page }, testInfo) => {
		const puts: unknown[] = [];
		let production: Record<string, string> | null = null;
		await signedInCentralManager(page, 'admin');
		await upgradesOn(page, { nextCycle, upcoming });
		await page.route((url) => url.pathname === `/Cluster/${clusterId}/upgrades`, (route) =>
			route.fulfill({
				json: [{
					id: 'cup-0',
					clusterId,
					organizationId,
					cycleId: 'cyc-fixture-2026-11',
					role: 'stage',
					source: 'scheduled',
					fromVersion: '5.6.0',
					toVersion: '5.6.1',
					status: 'done',
					scheduledAt: '2026-11-10T15:00:00Z',
					startedAt: '2026-11-10T15:00:05Z',
					finishedAt: '2026-11-10T15:18:00Z',
					reason: null,
				}],
			}));
		await page.route(
			(url) => url.pathname === `/Cluster/${clusterId}/linkedClusters`,
			(route) => route.fulfill({ json: { production, stage: null } }),
		);
		await page.route((url) => url.pathname === `/Cluster/${clusterId}/linkableClusters`, (route) =>
			route.fulfill({
				json: [{
					id: 'clu-labs',
					name: 'Labs Production',
					organizationId: 'org-labs',
					organizationName: 'Fixture Labs',
					available: true,
				}],
			}));
		await page.route((url) => url.pathname === `/Cluster/${clusterId}`, (route) => {
			if (route.request().method() !== 'PUT') { return route.fallback(); }
			puts.push(route.request().postDataJSON());
			production = {
				id: 'clu-labs',
				name: 'Labs Production',
				organizationId: 'org-labs',
				organizationName: 'Fixture Labs',
			};
			return route.fulfill({ json: { id: clusterId, upgradeBeforeClusterId: 'clu-labs' } });
		});

		await page.goto(`/#/${organizationId}/${clusterId}/upgrades`);
		const sections = page.getByRole('navigation', { name: 'Cluster sections' });
		await expect(sections.getByRole('link', { name: 'Upgrade History' })).toBeVisible();
		await expect(page.getByRole('table', { name: 'Upgrade history' })).toContainText('5.6.0 → 5.6.1');
		await page.screenshot({ path: testInfo.outputPath('upgrade-history.png'), fullPage: true });

		await sections.getByRole('link', { name: 'Stage Link' }).click();
		await expect(page.getByText("Staging isn't a stage cluster.")).toBeVisible();
		await page.getByLabel('Production cluster this cluster upgrades before').selectOption('clu-labs');
		await page.getByRole('button', { name: 'Save' }).click();
		await page.getByRole('alertdialog', { name: 'Set the stage link?' }).getByRole('button', {
			name: 'Save the stage link',
		})
			.click();
		await expect(page.getByRole('region', { name: 'Current stage link' })).toHaveText(
			'Staging upgrades before Labs Production in Fixture Labs.',
		);
		expect(puts).toEqual([{ upgradeBeforeClusterId: 'clu-labs' }]);
		await page.screenshot({ path: testInfo.outputPath('stage-link.png'), fullPage: true });
	},
);

test('nothing new shows while the routes answer 404', async ({ page }) => {
	const asked: string[] = [];
	await signedInCentralManager(page, 'admin');
	page.on('request', (request) => {
		const { pathname } = new URL(request.url());
		if (
			/^\/(NotificationSettings|NotificationPreference|UpgradeCycle|OrganizationLink)\b|\/(linkedClusters|linkableClusters|upgrades)$/
				.test(pathname)
		) {
			asked.push(pathname);
		}
	});

	await page.goto(`/#/${organizationId}`);
	const orgSections = page.getByRole('navigation', { name: 'Organization sections' });
	await expect(orgSections.getByRole('link', { name: 'Clusters' })).toBeVisible();
	await expect(orgSections.getByRole('link', { name: 'Upgrades' })).toHaveCount(0);
	await expect(orgSections.getByRole('link', { name: 'Notifications' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();

	await page.goto(`/#/${organizationId}/${clusterId}`);
	const clusterSections = page.getByRole('navigation', { name: 'Cluster sections' });
	await expect(clusterSections.getByRole('link', { name: 'Version' })).toBeVisible();
	await expect(clusterSections.getByRole('link', { name: 'Upgrade History' })).toHaveCount(0);
	await expect(clusterSections.getByRole('link', { name: 'Stage Link' })).toHaveCount(0);

	await page.goto(`/#/${organizationId}/upgrades`);
	await expect(page.getByText("Automatic upgrades aren't on for this organization yet.")).toBeVisible();
	await page.goto(`/#/${organizationId}/settings/notifications`);
	await expect(page.getByText("Notification settings aren't available for this organization.")).toBeVisible();
	await page.goto('/#/notifications');
	await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
	await expect(page.getByRole('region', { name: 'Email' })).toHaveCount(0);

	expect(asked).toEqual([]);
});
