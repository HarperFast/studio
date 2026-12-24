import { expect, type Locator, type Page, test } from '@playwright/test';
import { rememberAppSignIn } from './signInMarkers';

// The staff upgrade pages at 1280px, the narrowest desktop width staff use, against a mocked Central Manager whose
// names, reasons and codes are as long as real ones get.

const month = new Date().toISOString().slice(0, 7);
const at = (day: number, hour = 15) =>
	`${month}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

const ORG_NAMES = [
	'Northwind Global Logistics & Fulfillment Services (EMEA)',
	'Blue Harbor Analytics Platform Engineering',
	'Cedar Ridge Health Records Interchange',
	'Lumen Street Payments and Settlement Infrastructure',
];
const orgs = ORG_NAMES.map((name, index) => ({
	id: `org-${index}-7f3a9c2e`,
	name,
	type: 'ENTERPRISE',
	status: 'ACTIVE',
	upgradeTrack: index === 0 ? 'conservative' : 'standard',
}));
const clusterOf = (org: number, n: number) => `clu-${org}${n}-4b1d8e`;
const namesFor = (orgId: string) => {
	const index = orgs.findIndex((org) => org.id === orgId);
	if (index < 0) { return []; }
	return [{
		...orgs[index],
		clusters: [0, 1, 2].map((n) => ({
			id: clusterOf(index, n),
			name: `${['production-api', 'staging-api', 'analytics-warehouse'][n]}-${index}`,
			status: 'RUNNING',
			...(n === 0 ? { upgradeAfterClusterId: clusterOf(index, 1) } : {}),
			...(n === 1 ? { upgradeBeforeClusterId: clusterOf(index, 0) } : {}),
		})),
	}];
};

const LONG_REASON =
	'Customer change freeze during their quarterly financial close; the account team confirmed the window with the CTO and asked for a review afterwards.';

const SETTINGS = {
	mode: 'standard',
	modeSetBy: null,
	modeSetAt: null,
	refusedMode: null,
	invalidSettings: null,
	settings: { windowStartHourUtc: 15, windowEndHourUtc: 23, exceptionReviewDays: 30 },
};

const PLAN = {
	mode: 'standard',
	refusedMode: null,
	month,
	cycles: orgs.map((org, index) => ({
		id: `${org.id}:${month}`,
		organizationId: org.id,
		status: 'production',
		dryRun: false,
		noticeAt: at(1),
		stageAt: at(8),
		productionAt: at(10),
		pins: { '5': '5.4.2' },
		steps: [],
		upgrades: [
			{
				clusterId: clusterOf(index, 1),
				organizationId: org.id,
				role: 'stage',
				fromVersion: '5.3.8',
				toVersion: '5.4.2',
				status: index === 0 ? 'failed' : 'running',
				scheduledAt: at(8),
			},
			{
				clusterId: clusterOf(index, 0),
				organizationId: org.id,
				role: 'production',
				fromVersion: '5.3.8',
				toVersion: '5.4.2',
				status: 'due',
				scheduledAt: '2099-01-05T16:00:00.000Z',
				stageClusterId: clusterOf(index, 1),
				...(index < 2
					? {
						waitingOn: {
							outcome: index === 0 ? 'held' : 'waiting',
							reason: index === 0
								? `Its stage cluster ${clusterOf(0, 1)} failed (health-gate), so production waits for staff.`
								: `Its stage cluster ${clusterOf(1, 1)} has not finished yet.`,
						},
					}
					: {}),
			},
		],
	})),
	spread: [],
	builds: { '5.4.2': 4 },
	skipped: [],
	overdueExceptions: [],
};

const STATUS = {
	mode: 'standard',
	months: [month],
	behind: [],
	skipped: [],
	failed: orgs.map((org, index) => ({
		id: `cup-f${index}`,
		clusterId: clusterOf(index, 2),
		organizationId: org.id,
		fromVersion: '5.3.8',
		toVersion: '5.4.2',
		failureCode: 'health-gate',
		failedCheck: index % 2 ? 'component-load' : 'replication',
		error:
			'Instance 2 of 3 did not report replication caught up within the soak; the roll stopped with the other two upgraded.',
		finishedAt: at(9, 17),
	})),
	stuck: [],
	toPatch: [],
	waiting: [],
	interrupted: [],
	deadDeliveries: [],
	paused: [],
	autoPausedLines: {},
};

const releases = Array.from({ length: 6 }, (_, index) => ({
	id: `5.4.${6 - index}`,
	recommended: index !== 0,
	latest: index === 1,
	stable: index === 2,
	minimum: index === 5,
	names: index === 2 ? ['stable'] : index === 0 ? ['next', 'beta'] : [],
	releasedAt: `2026-12-0${1 + index}T00:00:00.000Z`,
	pausedAt: index === 3 ? at(4, 11) : null,
	pausedBy: null,
	pauseReason: index === 3 ? 'Replication stall after the health gate on two clusters.' : null,
	rollback: {
		withinMinor: index % 3 !== 0,
		toPreviousMinor: index % 2 ? false : null,
		notes: index === 2 ? 'No schema changes; safe to roll back within 5.4.' : null,
	},
}));

const exceptions = orgs.map((org, index) => ({
	id: `uex-${index}A7Q2`,
	organizationId: org.id,
	clusterId: index % 2 ? clusterOf(index, 2) : null,
	kind: index % 2 ? 'exclude' : 'stay',
	version: index % 2 ? null : '5.3.8',
	reason: LONG_REASON,
	approvedBy: 'Dana Whitfield, VP Customer Engineering',
	reviewDueAt: index < 2 ? '2026-11-20T00:00:00.000Z' : '2099-01-05T00:00:00.000Z',
	confirmedAt: index === 3 ? '2026-11-30T12:00:00.000Z' : null,
	confirmedBy: index === 3 ? 'usr-ops' : null,
	endedAt: null,
	endedBy: null,
}));

const ME = {
	id: 'usr-sky',
	email: 'sky.admin@harperdb.io',
	firstname: 'Sky',
	lastname: 'Admin',
	roles: {},
	fabricRole: 'fabric_admin',
	staffPermissions: ['upgrade:read', 'upgradePolicy:manage', 'upgrade:run', 'org:read', 'cluster:read'],
};

async function mockCentralManager(page: Page) {
	await rememberAppSignIn(page);
	await page.route(
		'**/*',
		(route) =>
			['fetch', 'xhr'].includes(route.request().resourceType())
				? route.fulfill({ status: 404, json: {} })
				: route.continue(),
	);
	await page.route('**/User/current', (route) => route.fulfill({ json: ME }));
	await page.route('**/SystemStatus/', (route) => route.fulfill({ json: [] }));
	await page.route('**/Admin/UpgradeSettings/', (route) => route.fulfill({ json: SETTINGS }));
	await page.route(/\/Admin\/Upgrade\/plan\?month=/, (route) => route.fulfill({ json: PLAN }));
	await page.route('**/Admin/Upgrade/status', (route) => route.fulfill({ json: STATUS }));
	await page.route('**/Admin/HarperRelease/', (route) => route.fulfill({ json: releases }));
	await page.route('**/Admin/UpgradeException/', (route) => route.fulfill({ json: exceptions }));
	await page.route(
		/\/Admin\/User\/[^/?]+$/,
		(route) =>
			route.fulfill({ json: { id: 'usr-ops', email: 'oz.ops@harperdb.io', firstname: 'Oz', lastname: 'Ops' } }),
	);
	await page.route(/\/Admin\/Organization\/\?/, (route) => {
		const named = /[?&]id=([^&]+)/.exec(decodeURIComponent(route.request().url()));
		return route.fulfill({ json: named ? namesFor(named[1]) : orgs });
	});
	await page.routeWebSocket('**/*', (socket) => socket.close());
}

const fitsWidth = (region: Locator) => region.evaluate((element) => element.scrollWidth <= element.clientWidth);

/** Whether `target` shows whole inside the scroll region, as it is now: scrolling it sideways is not allowed. */
async function shownWhole(region: Locator, target: Locator) {
	const [outer, inner] = await Promise.all([region.boundingBox(), target.boundingBox()]);
	const scrolled = await region.evaluate((element) => element.scrollLeft);
	return !!outer && !!inner && scrolled === 0 && inner.x >= outer.x - 0.5
		&& inner.x + inner.width <= outer.x + outer.width + 0.5;
}

test.beforeEach(async ({ page }) => {
	await mockCentralManager(page);
	await page.setViewportSize({ width: 1280, height: 900 });
});

test('the exceptions table fits at 1280px, every row’s actions in view', async ({ page }) => {
	await page.goto('/#/admin/upgrades/exceptions');
	const table = page.getByRole('region', { name: 'Exceptions' });
	await expect(table.getByRole('row')).toHaveCount(exceptions.length + 1);
	expect(await fitsWidth(table)).toBe(true);
	for (const exception of exceptions) {
		const actions = table.getByRole('row', { name: exception.id }).getByRole('button');
		await expect(actions.first()).toBeVisible();
		for (const action of await actions.all()) {
			expect(await shownWhole(table, action), `${exception.id}: ${await action.textContent()}`).toBe(true);
		}
	}
});

test('the failed upgrades fit at 1280px, each Finished time whole', async ({ page }) => {
	await page.goto('/#/admin/upgrades');
	const failed = page.getByRole('region', { name: /^Failed/ });
	await failed.scrollIntoViewIfNeeded();
	const rows = failed.getByRole('row');
	await expect(rows).toHaveCount(STATUS.failed.length + 1);
	expect(await fitsWidth(failed)).toBe(true);
	for (const row of (await rows.all()).slice(1)) {
		const finished = row.getByText(`${at(9, 17).slice(0, 16).replace('T', ' ')} UTC`);
		expect(await shownWhole(failed, finished)).toBe(true);
	}
});

test('the releases fit at 1280px, each row’s actions on one line', async ({ page }) => {
	await page.goto('/#/admin/upgrades/releases');
	const table = page.getByRole('region', { name: 'Releases' });
	await expect(table.getByRole('row')).toHaveCount(releases.length + 1);
	expect(await fitsWidth(table)).toBe(true);
	for (const release of releases) {
		const row = table.getByRole('row', { name: release.id });
		const actions = await row.getByRole('button').all();
		expect(actions.length).toBeGreaterThan(0);
		const tops = await Promise.all(actions.map(async (action) => Math.round((await action.boundingBox())!.y)));
		expect(new Set(tops).size, `${release.id}: actions on ${new Set(tops).size} lines`).toBe(1);
		for (const action of actions) { expect(await shownWhole(table, action)).toBe(true); }
	}
});
