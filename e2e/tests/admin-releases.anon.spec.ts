import { expect, type Page, test } from '@playwright/test';
import { rememberAppSignIn } from './signInMarkers';

const staff = (staffPermissions: string[]) => ({
	id: 'usr-staff',
	email: 'staff@harperdb.io',
	firstname: 'Sky',
	lastname: 'Admin',
	roles: {},
	fabricRole: 'fabric_staff',
	staffPermissions,
});

const settings = {
	mode: 'dry-run',
	modeSetBy: null,
	modeSetAt: null,
	refusedMode: null,
	settings: { windowStartHourUtc: 15, windowEndHourUtc: 23 },
	invalidSettings: null,
};

interface Release {
	id: string;
	names: string[];
	pausedAt: string | null;
	pauseReason: string | null;
	[field: string]: unknown;
}

const release = (id: string, extra: Partial<Release> = {}): Release => ({
	id,
	recommended: true,
	minimum: false,
	latest: false,
	stable: false,
	names: [],
	releasedAt: '2026-12-01T00:00:00.000Z',
	pausedAt: null,
	pauseReason: null,
	rollback: { withinMinor: true, toPreviousMinor: null, notes: null },
	...extra,
});

async function mockCentralManager(
	page: Page,
	{ permissions, served = true }: { permissions: string[]; served?: boolean },
) {
	const state = {
		releases: [release('5.4.2', { names: ['stable'], latest: true, stable: true }), release('5.4.1')],
		posted: [] as unknown[],
		patched: [] as unknown[],
	};
	await rememberAppSignIn(page);
	await page.route(
		'**/*',
		(route) =>
			['fetch', 'xhr'].includes(route.request().resourceType())
				? route.fulfill({ status: 404, json: {} })
				: route.continue(),
	);
	await page.route('**/User/current', (route) => route.fulfill({ json: staff(permissions) }));
	if (!served) { return state; }
	await page.route('**/Admin/UpgradeSettings/', (route) => route.fulfill({ json: settings }));
	await page.route('**/Admin/HarperRelease/', (route) => {
		if (route.request().method() === 'GET') { return route.fulfill({ json: state.releases }); }
		const body = route.request().postDataJSON() as { version: string; names?: string[] };
		state.posted.push(body);
		const added = release(body.version, { names: body.names ?? [] });
		state.releases = [added, ...state.releases];
		return route.fulfill({ json: added });
	});
	await page.route(/\/Admin\/HarperRelease\/[^/?]+$/, (route) => {
		const version = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!);
		if (route.request().method() === 'GET') {
			return route.fulfill({ json: state.releases.find((row) => row.id === version) });
		}
		const change = route.request().postDataJSON() as { paused?: boolean; pauseReason?: string };
		state.patched.push({ version, change });
		state.releases = state.releases.map((row) =>
			row.id === version
				? { ...row, pausedAt: change.paused ? new Date().toISOString() : null, pauseReason: change.pauseReason ?? null }
				: row
		);
		return route.fulfill({ json: state.releases.find((row) => row.id === version) });
	});
	await page.routeWebSocket('**/*', (socket) => socket.close());
	return state;
}

test(
	'staff who can read upgrades see the releases under Upgrades, with no way to change them',
	async ({ page }, testInfo) => {
		await mockCentralManager(page, { permissions: ['upgrade:read', 'region:read'] });
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.goto('/#/admin/upgrades/releases');
		const rail = page.getByRole('navigation', { name: 'Admin sections' });
		await expect(rail.getByRole('link', { name: 'Upgrades' })).toBeVisible();
		await expect(rail.getByRole('link', { name: 'Releases' })).toBeVisible();
		const stable = page.getByRole('row', { name: '5.4.2' });
		await expect(stable.getByText('stable')).toBeVisible();
		await expect(stable.getByText('Within its minor: safe')).toBeVisible();
		await expect(stable.getByText('Recommended', { exact: true })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Add release' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0);
		await page.screenshot({ path: testInfo.outputPath('releases-read-only.png'), fullPage: true });
	},
);

test('a staff member granted upgradePolicy:manage adds a release and pauses one', async ({ page }, testInfo) => {
	const state = await mockCentralManager(page, {
		permissions: ['upgrade:read', 'upgradePolicy:manage', 'region:read'],
	});
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/#/admin/upgrades/releases');

	await page.getByRole('button', { name: 'Add release' }).click();
	const add = page.getByRole('dialog', { name: 'Add a Harper release' });
	await add.getByLabel('Version').fill('5.4.3');
	await add.getByLabel('Labels (comma separated)').fill('next');
	await page.screenshot({ path: testInfo.outputPath('releases-add.png') });
	await add.getByRole('button', { name: 'Add release' }).click();
	await expect(add).toHaveCount(0);
	await expect(page.getByRole('row', { name: '5.4.3' }).getByText('next')).toBeVisible();
	expect(state.posted).toEqual([
		{
			version: '5.4.3',
			releasedAt: null,
			names: ['next'],
			rollback: { withinMinor: null, toPreviousMinor: null, notes: null },
		},
	]);

	await page.getByRole('row', { name: '5.4.1' }).getByRole('button', { name: 'Actions for 5.4.1' }).click();
	await page.getByRole('menuitem', { name: 'Pause…' }).click();
	const pause = page.getByRole('dialog', { name: 'Pause 5.4.1' });
	await expect(pause.getByRole('button', { name: 'Pause and start stage rollbacks' })).toHaveCount(0);
	await pause.getByLabel('Reason').fill('replication stall');
	await pause.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect(pause).toHaveCount(0);
	await expect(page.getByRole('row', { name: '5.4.1' }).getByText('replication stall')).toBeVisible();
	expect(state.patched).toEqual([{ version: '5.4.1', change: { paused: true, pauseReason: 'replication stall' } }]);
	await page.screenshot({ path: testInfo.outputPath('releases-paused.png'), fullPage: true });
});

test('a central manager without the upgrade routes shows no Upgrades item, and the page says so', async ({ page }) => {
	await mockCentralManager(page, {
		permissions: ['upgrade:read', 'upgradePolicy:manage', 'region:read'],
		served: false,
	});
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/#/admin/regions');
	const rail = page.getByRole('navigation', { name: 'Admin sections' });
	await expect(rail.getByRole('link', { name: 'Regions' })).toBeVisible();
	await expect(rail.getByRole('link', { name: 'Upgrades' })).toHaveCount(0);
	await page.goto('/#/admin/upgrades/releases');
	await expect(page.getByText("The release table isn't available on this Central Manager yet.")).toBeVisible();
});
