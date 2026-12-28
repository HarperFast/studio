// Screenshots of the Scheduled scaling screens, for reviewing them without a control plane that has the schedule
// routes. It starts its own dev server with the flag on and the control plane URL set to an address that cannot
// resolve, and answers every control plane request inside the browser from the fixtures below. It needs no
// credentials and reaches no live service: the only other requests let out are the app's web fonts, and without a
// network the pages just fall back to a system font.
//
// Self-contained: Node runs this file by type stripping, which cannot resolve this repo's extensionless imports.
//
// From e2e/, once `pnpm install` has run in the repo root:
//
//   pnpm install && pnpm install:browser   # one time
//   pnpm screenshots:scheduled-scaling
//
// The PNGs land in e2e/screenshots/scheduled-scaling/, which is git-ignored.
import { type BrowserContext, chromium, type Page, type Route } from '@playwright/test';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const e2eDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(e2eDir);
const outDir = path.join(e2eDir, 'screenshots', 'scheduled-scaling');

// `.invalid` is reserved (RFC 2606): a request that got past the routing below would still reach nothing.
const CONTROL_PLANE = 'http://control-plane.invalid';
const FONTS = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];
/** Must match `signInMarkerKey(OverallAppSignIn)` in `src/features/auth/store/signInMarkers.ts`. */
const APP_SIGN_IN_MARKER = 'Studio:PotentiallyAuthenticated:OverallAppSignIn';

// The schedule below starts scaling up at 14:00 UTC on Feb 15, needs its capacity by 14:00 on Feb 16 and scales down
// from 14:00 on Feb 18. Each screenshot stops the page's clock at a moment its status could be true: before anything
// has happened for a schedule waiting to start, and after every time it shows as applied.
const NOW = '2027-02-10T12:00:00.000Z';
const AT = {
	upDue: '2027-02-15T14:05:00.000Z',
	scalingUp: '2027-02-15T14:12:00.000Z',
	upFailed: '2027-02-15T15:00:00.000Z',
	scaledUp: '2027-02-16T15:00:00.000Z',
	capacityLate: '2027-02-16T14:40:00.000Z',
	downDue: '2027-02-18T14:05:00.000Z',
	scalingDown: '2027-02-18T14:12:00.000Z',
	downFailed: '2027-02-18T15:00:00.000Z',
	done: '2027-02-18T16:00:00.000Z',
};
const SCALE_UP_APPLIED = '2027-02-15T14:20:00.000Z';
/** Before every moment a schedule below is shown at. */
const CREATED = '2027-02-01T00:00:00.000Z';
const SCALE_DOWN_APPLIED = '2027-02-18T14:25:00.000Z';
const ORG = 'org-fixture';
const CLUSTER = 'clu-fixture';
const TIME_ZONE = 'America/New_York';

const limits = { minNoticeHours: 24, leadHours: 24, minScaleDownGapHours: 24 };
const catalog = [
	{
		id: 'us-low',
		region: 'US East',
		latencyDescription: '83ms, small distribution',
		instanceCount: 2,
		purchasedBlockMultiplier: 1,
	},
	{
		id: 'us-lower',
		region: 'US East',
		latencyDescription: '65ms, medium distribution',
		instanceCount: 4,
		purchasedBlockMultiplier: 2,
	},
	// The same size as the tier above at another latency, as region admin allows: the form tells the two apart.
	{
		id: 'us-lower-b',
		region: 'US East',
		latencyDescription: '60ms, medium distribution',
		instanceCount: 4,
		purchasedBlockMultiplier: 2,
	},
	{
		id: 'us-lowest',
		region: 'US East',
		latencyDescription: '52ms, large distribution',
		instanceCount: 6,
		purchasedBlockMultiplier: 3,
	},
	{
		id: 'eu-low',
		region: 'EU West',
		latencyDescription: '88ms, small distribution',
		instanceCount: 2,
		purchasedBlockMultiplier: 1,
	},
	{
		id: 'eu-lower',
		region: 'EU West',
		latencyDescription: '70ms, medium distribution',
		instanceCount: 4,
		purchasedBlockMultiplier: 2,
	},
];
const organizationRegions = [
	{ id: 'oreg-racks', organizationId: ORG, name: 'Racks', active: true, placement: { gcp: ['dc-1', 'dc-2'] } },
];
const plan = {
	id: 'plan-standard',
	name: 'Standard',
	deploymentType: 'colocated',
	deploymentDescription: 'Colocated',
	performanceDescription: 'Standard',
	priceUsd: 100,
	planLevel: 1,
	planLimits: { expirationMonths: 1 },
};
const cluster = {
	id: CLUSTER,
	name: 'Shop',
	organizationId: ORG,
	status: 'RUNNING',
	fqdn: 'shop.example.test',
	abbreviatedName: 'shop',
	resetPassword: false,
	plans: [
		{ planId: 'plan-standard', regionId: 'us-low' },
		{ planId: 'plan-standard', regionId: 'eu-low' },
		{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
	],
	instances: [
		{ id: 'ins-1', name: 'ins-1', status: 'RUNNING', version: '5.3.1' },
		{ id: 'ins-2', name: 'ins-2', status: 'RUNNING', version: '5.3.1' },
	],
};
const organization = { id: ORG, name: 'Fixture Organization', subdomain: 'fixture', clusters: [cluster] };
const user = {
	id: 'usr-fixture',
	firstname: 'Fixture',
	lastname: 'User',
	email: 'fixture@example.test',
	// Staff, so the staff list opens too.
	fabricRole: 'fabric_admin',
	staffPermissions: ['cluster:read', 'org:read', 'host:read', 'region:read'],
	roles: {
		[ORG]: { organizationId: ORG, organizationName: 'Fixture Organization', permission: { super_user: true } },
	},
};

type Action = { allowed: boolean; reason: string | null };
type Schedule = Record<string, unknown>;
const allowed: Action = { allowed: true, reason: null };
const refused: Action = { allowed: false, reason: null };
const nothingAllowed = {
	edit: refused,
	cancel: refused,
	changeScaleDown: refused,
	removeScaleDown: refused,
	scheduleScaleDown: refused,
};

/** A schedule in the contract's shape: US East grows from 2 instances to 4 and the custom region by one unit. */
function schedule(overrides: Schedule = {}): Schedule {
	return {
		id: CLUSTER,
		createdAt: CREATED,
		revision: 7,
		status: 'scheduled',
		capacityNeededBy: '2027-02-16T14:00:00.000Z',
		scaleUpStartsAt: '2027-02-15T14:00:00.000Z',
		scaleDownAt: '2027-02-18T14:00:00.000Z',
		scaleUpAppliedAt: null,
		scaleDownAppliedAt: null,
		cancelledAt: null,
		regionPlans: [
			{ planId: 'plan-standard', regionId: 'us-lower' },
			{ planId: 'plan-standard', regionId: 'eu-low' },
			{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 },
		],
		basePlans: cluster.plans,
		regions: [
			{ regionId: 'us-low', region: 'US East', before: 2, target: 4, after: 2 },
			{ regionId: 'oreg-racks', region: 'Racks', before: 4, target: 6, after: 4 },
			{ regionId: 'eu-low', region: 'EU West', before: 2, target: 2, after: 2 },
		],
		attention: null,
		actions: { ...nothingAllowed, edit: allowed, cancel: allowed, changeScaleDown: allowed, removeScaleDown: allowed },
		...overrides,
	};
}

/** The staff list: one row per kind the page tells apart, across made-up organizations. */
const adminRows = [
	{
		organizationId: 'org-example-a',
		organizationName: 'Example Org A',
		clusterId: 'clu-example-shop',
		clusterName: 'shop',
		schedule: schedule({
			id: 'clu-example-shop',
			createdAt: '2027-01-28T16:00:00.000Z',
			status: 'failed',
			scaleUpStartsAt: '2027-02-10T09:00:00.000Z',
			capacityNeededBy: '2027-02-11T09:00:00.000Z',
			attention: { kind: 'failed', phase: 'scale-up', message: 'Instance ins-3 did not start.' },
		}),
		forecast: { outcome: 'fits', checkedAt: '2027-02-10T08:40:00.000Z' },
		lastFailure: { at: '2027-02-10T09:20:00.000Z', message: 'Instance ins-3 did not start in US East.' },
	},
	{
		organizationId: 'org-example-b',
		organizationName: 'Example Org B',
		clusterId: 'clu-example-api',
		clusterName: 'api',
		schedule: schedule({
			id: 'clu-example-api',
			createdAt: '2027-02-03T10:30:00.000Z',
			scaleUpStartsAt: '2027-02-14T15:00:00.000Z',
			capacityNeededBy: '2027-02-15T15:00:00.000Z',
			attention: { kind: 'needs-replan', phase: null, message: '' },
		}),
		forecast: { outcome: 'fits', checkedAt: '2027-02-10T11:45:00.000Z' },
		lastFailure: null,
	},
	{
		organizationId: 'org-example-c',
		organizationName: 'Example Org C',
		clusterId: 'clu-example-web',
		clusterName: 'web',
		schedule: schedule({
			id: 'clu-example-web',
			createdAt: '2027-02-06T19:15:00.000Z',
			scaleUpStartsAt: '2027-02-20T08:00:00.000Z',
			capacityNeededBy: '2027-02-21T08:00:00.000Z',
			scaleDownAt: '2027-02-23T08:00:00.000Z',
		}),
		forecast: { outcome: 'adds-hosts', stale: true, checkedAt: '2027-02-08T03:00:00.000Z' },
		lastFailure: null,
	},
	{
		organizationId: 'org-example-a',
		organizationName: 'Example Org A',
		clusterId: 'clu-example-docs',
		clusterName: 'docs',
		schedule: schedule({
			id: 'clu-example-docs',
			createdAt: '2027-02-02T08:00:00.000Z',
			scaleUpStartsAt: '2027-02-11T09:00:00.000Z',
			capacityNeededBy: '2027-02-12T09:00:00.000Z',
		}),
		forecast: {
			outcome: 'adds-hosts',
			checkedAt: '2027-02-10T11:50:00.000Z',
			hostsByRegion: [
				{ regionId: 'us-low', region: 'US East', hosts: 2 },
				{ regionId: 'oreg-racks', region: 'Racks', hosts: 1 },
			],
		},
		lastFailure: null,
	},
	{
		organizationId: 'org-example-b',
		organizationName: 'Example Org B',
		clusterId: 'clu-example-queue',
		clusterName: 'queue',
		schedule: schedule({
			id: 'clu-example-queue',
			createdAt: '2027-02-05T13:45:00.000Z',
			scaleUpStartsAt: '2027-02-13T09:00:00.000Z',
			capacityNeededBy: '2027-02-14T09:00:00.000Z',
		}),
		forecast: {
			outcome: 'adds-hosts',
			checkedAt: '2027-02-10T11:30:00.000Z',
			hostsByRegion: [{ regionId: 'us-low', region: 'US East', hosts: 1 }],
			problem: 'No allowed host type in US East.',
		},
		lastFailure: null,
	},
	{
		organizationId: 'org-example-d',
		organizationName: 'Example Org D',
		clusterId: 'clu-example-search',
		clusterName: 'search',
		schedule: schedule({
			id: 'clu-example-search',
			createdAt: '2027-02-04T09:20:00.000Z',
			scaleUpStartsAt: '2027-02-12T09:00:00.000Z',
			capacityNeededBy: '2027-02-13T09:00:00.000Z',
		}),
		forecast: { outcome: 'fits', checkedAt: '2027-02-10T11:55:00.000Z' },
		lastFailure: null,
	},
];

/** What the schedule and cluster routes answer now; each screenshot sets them before loading the page. */
const state: { schedule: Schedule | null; clusterPlans: typeof cluster.plans } = {
	schedule: null,
	clusterPlans: cluster.plans,
};
const unanswered = new Set<string>();
const blocked = new Set<string>();
const layoutProblems: string[] = [];

/**
 * Every table-like block on the page, measured the way it renders: each row's first and last cell must hold its content
 * 12 px in from the row's sides, as the admin tables do (`TABLE_CELL_INSET`), and a body cell 8 px from its top and
 * bottom. Found by heading, so the schedule's timeline, a list and not a table, is left out.
 */
async function checkInsets(page: Page, where: string) {
	const problems = await page.evaluate(() => {
		const px = (element: Element, property: string) => parseFloat(getComputedStyle(element).getPropertyValue(property));
		const found: string[] = [];
		const content = (cell: Element) => {
			const box = cell.getBoundingClientRect();
			return {
				left: box.left + px(cell, 'border-left-width') + px(cell, 'padding-left'),
				right: box.right - px(cell, 'border-right-width') - px(cell, 'padding-right'),
				top: box.top + px(cell, 'border-top-width') + px(cell, 'padding-top'),
				bottom: box.bottom - px(cell, 'border-bottom-width') - px(cell, 'padding-bottom'),
			};
		};
		const inset = (name: string, row: Element, cells: Element[], body: boolean) => {
			if (!cells.length) { return; }
			const box = row.getBoundingClientRect();
			const sides = [
				content(cells[0]).left - box.left - px(row, 'border-left-width'),
				box.right - px(row, 'border-right-width') - content(cells[cells.length - 1]).right,
			];
			if (body) {
				// The tallest cell sets the row's height, so it is the one whose padding shows above and below.
				sides.push(
					Math.min(...cells.map((cell) => content(cell).top - box.top - px(row, 'border-top-width'))),
					Math.min(...cells.map((cell) => box.bottom - px(row, 'border-bottom-width') - content(cell).bottom)),
				);
			}
			const expected = body ? [12, 12, 8, 8] : [12, 12];
			// A collapsed table border takes up to a pixel of the cell it sits on.
			if (sides.some((side, index) => Math.abs(side - expected[index]) > 1)) {
				found.push(`${name}: ${sides.map((side) => Math.round(side)).join('/')} (want ${expected.join('/')})`);
			}
		};
		const section = (heading: string) =>
			[...document.querySelectorAll('section')].find((candidate) =>
				candidate.querySelector('h3')?.textContent === heading
			);
		document.querySelectorAll('table tr').forEach((row, index) => {
			const body = !row.closest('thead');
			inset(`table row ${index}`, row, [...row.children], body);
		});
		const regions = section('Regional changes');
		regions?.querySelectorAll('li[role="group"]').forEach((row, index) => {
			const cells = [...row.children];
			const stacked = getComputedStyle(row).gridTemplateColumns.split(' ').length < 2;
			// Stacked, the card holds the inset and each label-and-value is one cell under the last.
			inset(`region row ${index}`, row, stacked ? [cells[0], cells[cells.length - 1]] : cells, true);
		});
		const header = regions?.querySelector('[aria-hidden="true"]');
		if (header && getComputedStyle(header).display !== 'none') {
			inset('region header', header, [...header.children], false);
		}
		section('Review and billing')?.querySelectorAll('dl > div').forEach((row, index) => {
			inset(`review row ${index}`, row, [...row.children], true);
		});
		return found;
	});
	for (const problem of problems) { layoutProblems.push(`${where}: ${problem}`); }
	console.log(`  insets at ${where}: ${problems.length ? `${problems.length} off` : 'every cell 12 px in, body 8 px'}`);
}

/** Whether the staff list's table needs its own sideways scroll at this width; at 1680 px it must not. */
async function staffWidth(page: Page, width: number) {
	const { scroll, client } = await page.evaluate(() => {
		const container = document.querySelector('[data-slot="table-container"]')!;
		return { scroll: container.scrollWidth, client: container.clientWidth };
	});
	console.log(
		`  staff list at ${width} px: ${scroll <= client ? `fits (${client} px)` : `scrolls (${scroll} of ${client} px)`}`,
	);
	if (width >= 1680 && scroll > client) {
		layoutProblems.push(`the staff list scrolls sideways at ${width} px (${scroll} of ${client} px)`);
	}
}

/** The control plane, as far as these screens reach it. `undefined` is a request nothing here answers. */
function controlPlane(method: string, pathname: string): unknown {
	const route = pathname.replace(/\/+$/, '');
	if (route === '/User/current') { return user; }
	if (route === `/Organization/${ORG}`) { return organization; }
	if (route === `/Cluster/${CLUSTER}`) { return { ...cluster, plans: state.clusterPlans }; }
	if (route === `/Cluster/${CLUSTER}/usage`) {
		return { clusterId: CLUSTER, selfManaged: false, renewsAt: null, totals: null, mostConstrained: null, regions: [] };
	}
	if (route.startsWith('/Plan')) { return [plan]; }
	if (route.startsWith('/OrganizationRegion')) { return organizationRegions; }
	if (route.startsWith('/Region')) { return catalog; }
	if (route.startsWith('/HarperVersions')) {
		return { value: [{ name: 'current', version: '5.3.1' }, { name: 'stable', version: '5.3.1' }] };
	}
	if (route === `/ClusterScaleSchedule/${CLUSTER}`) {
		if (method === 'POST') { state.schedule = schedule({ createdAt: NOW }); }
		return { limits, schedule: state.schedule };
	}
	if (route === '/Admin/ScaleSchedule') { return adminRows; }
	if (route.includes('Notification') || route.includes('SystemStatus')) { return []; }
	return undefined;
}

function answer(route: Route, appOrigin: string) {
	const request = route.request();
	const url = new URL(request.url());
	if (url.origin === appOrigin || FONTS.includes(url.origin)) { return route.continue(); }
	if (url.origin === CONTROL_PLANE) {
		const body = controlPlane(request.method(), url.pathname);
		if (body === undefined) {
			unanswered.add(`${request.method()} ${url.pathname}`);
			return route.fulfill({ status: 404, json: { error: 'Not mocked by the screenshot script' } });
		}
		return route.fulfill({ json: body });
	}
	blocked.add(url.origin);
	return route.abort('blockedbyclient');
}

async function openPage(context: BrowserContext, appOrigin: string): Promise<Page> {
	const page = await context.newPage();
	await page.clock.setFixedTime(new Date(NOW));
	// Only in the top frame, as `e2e/tests/signInMarkers.ts` explains.
	await page.addInitScript((key) => {
		if (window === window.top) { localStorage.setItem(key, 'fixture'); }
	}, APP_SIGN_IN_MARKER);
	// The dev server's own socket stays open, or Vite reloads the page; every other socket is refused.
	await page.routeWebSocket((url) => url.host !== new URL(appOrigin).host, (socket) => socket.close());
	await page.route('**/*', (route) => answer(route, appOrigin));
	return page;
}

/**
 * The app's own dev server, with this run's settings ahead of anything in `.env.local`. Vite picks a free port and
 * prints the address it bound: that line, from this child, is the only readiness signal another listener can't fake.
 */
async function startDevServer(): Promise<{ server: ChildProcess; origin: string }> {
	const server = spawn(
		process.execPath,
		[path.join(repoRoot, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1'],
		{
			cwd: repoRoot,
			env: {
				...process.env,
				VITE_SCHEDULED_SCALING: 'true',
				VITE_CENTRAL_MANAGER_API_URL: CONTROL_PLANE,
				VITE_DISABLE_DEVTOOLS: 'true',
			},
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	);
	// The address is read from stdout alone, so stderr landing between two chunks can't complete a cut-off line;
	// `output` keeps both, for the error message.
	let stdout = '';
	let output = '';
	try {
		const origin = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new Error(`The dev server didn't start within two minutes:\n${output}`));
			}, 120_000);
			server.stdout?.on('data', (chunk) => {
				stdout += chunk;
				output += chunk;
				// A whole line, so a chunk that ends inside the port number isn't read as a shorter one.
				const local = stripVTControlCharacters(stdout).match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)\/?\r?\n/);
				if (local) {
					clearTimeout(timer);
					resolve(local[1]);
				}
			});
			server.stderr?.on('data', (chunk) => {
				output += chunk;
			});
			server.once('exit', () => {
				clearTimeout(timer);
				reject(
					new Error(
						`The dev server stopped before it started (did \`pnpm install\` run in the repo root?):\n${output}`,
					),
				);
			});
		});
		return { server, origin };
	} catch (error) {
		server.kill();
		throw error;
	}
}

async function takeScreenshots(appOrigin: string) {
	const browser = await chromium.launch();
	try {
		const contextOptions = { timezoneId: TIME_ZONE, locale: 'en-US', colorScheme: 'light' as const };
		const context = await browser.newContext({ ...contextOptions, viewport: { width: 1280, height: 900 } });
		const page = await openPage(context, appOrigin);
		const schedulePage = `${appOrigin}/#/${ORG}/${CLUSTER}/scheduled-scaling`;
		const top = (height: number) => ({ clip: { x: 0, y: 100, width: 1280, height } });
		const shot = async (
			name: string,
			options: { clip?: { x: number; y: number; width: number; height: number } } = {},
		) => {
			await page.screenshot({ path: path.join(outDir, `${name}.png`), ...options });
			console.log(`  ${name}.png`);
		};
		// A full-page capture repeats the fixed header partway down; a viewport as tall as the page doesn't.
		const wholePage = async (name: string) => {
			const height = await page.evaluate(() => document.documentElement.scrollHeight);
			await page.setViewportSize({ width: 1280, height });
			await page.waitForTimeout(300);
			await shot(name);
			await page.setViewportSize({ width: 1280, height: 900 });
		};
		const view = async (overrides: Schedule | null, at = NOW, clusterPlans = cluster.plans) => {
			state.schedule = overrides === null ? null : schedule(overrides);
			state.clusterPlans = clusterPlans;
			await page.clock.setFixedTime(new Date(at));
			await page.goto(schedulePage);
			await page.reload();
			await page.getByRole('heading', { name: 'Scheduled scaling', level: 1 }).waitFor();
			// The page heading comes before the read: wait for what the read shows, so no capture is the loading state.
			await (overrides === null
				? page.getByText('No scaling is scheduled.')
				: page.getByRole('heading', { level: 2 }).first()).waitFor();
			await page.waitForTimeout(600);
		};

		// The empty state, then the form with its review.
		await view(null);
		await shot('01-empty-state', top(420));
		await page.getByRole('button', { name: 'Schedule a scale-up' }).click();
		await page.getByLabel('Capacity needed by').fill('2027-02-16T09:00');
		await page.getByRole('radio', { name: 'Schedule a scale-down' }).click();
		await page.getByRole('button', { name: '+2 days' }).click();
		await page.getByRole('combobox', { name: 'Capacity after scale-up in US East' }).click();
		await page.getByRole('option', { name: '4 instances 65ms, medium distribution' }).click();
		await page.getByLabel('Units after scale-up in Racks').fill('3');
		await page.getByRole('checkbox').check();
		await page.waitForTimeout(300);
		await checkInsets(page, 'the form, 1280 px');
		await wholePage('02-form');

		// A wall time the clocks pass twice, then one they skip.
		await page.getByLabel('Capacity needed by').fill('2027-11-07T01:30');
		await page.getByText('Which one do you mean?').waitFor();
		await shot('03-dst-repeated', top(640));
		await page.getByLabel('Capacity needed by').fill('2027-03-14T02:30');
		await page.getByLabel('Capacity needed by').blur();
		await page.waitForTimeout(300);
		await shot('04-dst-gap', top(520));

		// Every status header, each at a moment it could be true. Once the scale-up is applied, only the scale-down can
		// still change.
		const scaledUp = { scaleUpAppliedAt: SCALE_UP_APPLIED };
		const scaledUpSchedule = {
			...scaledUp,
			status: 'scaled-up',
			actions: { ...nothingAllowed, changeScaleDown: allowed, removeScaleDown: allowed },
		};
		const statuses: Array<[string, Schedule, string]> = [
			['scheduled', {}, NOW],
			['scale-up-due', { status: 'scale-up-due', actions: { ...nothingAllowed, cancel: allowed } }, AT.upDue],
			['scaling-up', { status: 'scaling-up', actions: nothingAllowed }, AT.scalingUp],
			['scaled-up', scaledUpSchedule, AT.scaledUp],
			['scale-down-due', { ...scaledUp, status: 'scale-down-due', actions: nothingAllowed }, AT.downDue],
			['scaling-down', { ...scaledUp, status: 'scaling-down', actions: nothingAllowed }, AT.scalingDown],
			['done', {
				...scaledUp,
				status: 'done',
				scaleDownAppliedAt: SCALE_DOWN_APPLIED,
				actions: nothingAllowed,
			}, AT.done],
			['cancelled', { status: 'cancelled', cancelledAt: '2027-02-10T11:00:00.000Z', actions: nothingAllowed }, NOW],
			['failed', {
				status: 'failed',
				attention: { kind: 'failed', phase: 'scale-up', message: 'Instance ins-3 did not start in US East.' },
				actions: { ...nothingAllowed, cancel: allowed },
			}, AT.upFailed],
		];
		for (const [index, [status, overrides, at]] of statuses.entries()) {
			await view(overrides, at);
			if (status === 'scheduled') {
				await checkInsets(page, 'the schedule, 1280 px');
				await wholePage(`1${index}-status-${status}`);
			} else {
				await shot(`1${index}-status-${status}`, top(560));
			}
		}

		// Every banner, and the re-plan form one of them opens. A re-plan is asked for because the cluster's capacity
		// changed after the schedule was saved: here EU West was scaled up from 2 instances to 4 by hand.
		const changedByHand = cluster.plans.map((plan) =>
			plan.regionId === 'eu-low' ? { ...plan, regionId: 'eu-lower' } : plan
		);
		await view({ attention: { kind: 'needs-replan', phase: null, message: '' } }, NOW, changedByHand);
		await shot('20-banner-needs-replan', top(420));
		await page.getByRole('button', { name: 'Re-plan scale-up' }).click();
		await page.waitForTimeout(300);
		await wholePage('21-replan-form');
		await view({
			...scaledUp,
			status: 'failed',
			attention: { kind: 'failed', phase: 'scale-down', message: 'Instance ins-2 did not stop.' },
			actions: nothingAllowed,
		}, AT.downFailed);
		await shot('23-banner-failed', top(420));
		await view({ status: 'scale-up-due', actions: { ...nothingAllowed, cancel: allowed } }, AT.capacityLate);
		await shot('24-banner-capacity-late-not-started', top(420));
		await view({ status: 'scaling-up', actions: nothingAllowed }, AT.capacityLate);
		await shot('25-banner-capacity-late-running', top(420));

		// A schedule can be cancelled only before its scale-up is applied; after it, removing the scale-down ends it.
		await view({}, NOW);
		await page.getByRole('button', { name: 'Cancel schedule' }).click();
		await page.getByRole('alertdialog').waitFor();
		await page.waitForTimeout(300);
		await shot('26-cancel-dialog-not-applied');
		await page.getByRole('button', { name: 'Keep schedule' }).click();
		await view(scaledUpSchedule, AT.scaledUp);
		await page.getByRole('button', { name: 'Remove scale-down' }).click();
		await page.getByRole('alertdialog').waitFor();
		await page.waitForTimeout(300);
		await shot('27-remove-scale-down-scaled-up');
		await page.getByRole('button', { name: 'Keep scale-down' }).click();

		// The overview's chip and the cluster editor, while the scale-up is still to come.
		state.schedule = schedule();
		state.clusterPlans = cluster.plans;
		await page.clock.setFixedTime(new Date(NOW));
		await page.goto(`${appOrigin}/#/${ORG}/${CLUSTER}`);
		// A hash change keeps the app, and its cached read of the last schedule shown; a reload asks again.
		await page.reload();
		await page.getByText('Scale-up scheduled ·').waitFor({ timeout: 15_000 });
		await shot('30-overview-chip', top(300));
		// The cluster editor at each phase of the schedule.
		const editor = async (
			name: string,
			line: string,
			overrides: Schedule | null = null,
			at = NOW,
			clusterPlans = cluster.plans,
		) => {
			if (overrides) { state.schedule = schedule(overrides); }
			state.clusterPlans = clusterPlans;
			await page.clock.setFixedTime(new Date(at));
			await page.goto(`${appOrigin}/#/${ORG}/${CLUSTER}/edit`);
			await page.reload();
			await page.getByText(line).waitFor({ timeout: 15_000 });
			await page.waitForTimeout(300);
			await wholePage(name);
		};
		await editor('31-editor-size-lock', 'This cluster has a scheduled scale-up.');
		// Scaled up, the cluster runs the planned capacity.
		await editor(
			'32-editor-size-lock-scaled-up',
			'This cluster has a scheduled scale-down.',
			scaledUpSchedule,
			AT.scaledUp,
			schedule().regionPlans as typeof cluster.plans,
		);
		await editor(
			'33-editor-size-lock-scaling',
			'Scaling is in progress on this cluster.',
			{ status: 'scaling-up', actions: nothingAllowed },
			AT.scalingUp,
		);

		// The staff list, on its default view and on "Will add hosts".
		await page.setViewportSize({ width: 1680, height: 900 });
		await page.goto(`${appOrigin}/#/admin/scheduled-scaling`);
		await page.getByRole('table').waitFor({ timeout: 15_000 });
		await page.waitForTimeout(300);
		await checkInsets(page, 'the staff list, 1680 px');
		await staffWidth(page, 1680);
		await shot('40-staff-page');
		await page.getByRole('button', { name: 'Will add hosts' }).click();
		await page.waitForTimeout(300);
		await shot('41-staff-will-add-hosts');
		await page.getByRole('button', { name: 'Needs attention' }).click();
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.waitForTimeout(300);
		await checkInsets(page, 'the staff list, 1280 px');
		await staffWidth(page, 1280);
		await shot('42-staff-page-1280');
		await context.close();

		// A phone-width screen, where each region's row stacks.
		const narrow = await browser.newContext({ ...contextOptions, viewport: { width: 390, height: 844 } });
		const phone = await openPage(narrow, appOrigin);
		state.schedule = null;
		await phone.goto(schedulePage);
		await phone.getByRole('button', { name: 'Schedule a scale-up' }).click();
		await phone.getByLabel('Capacity needed by').fill('2027-02-16T09:00');
		await phone.getByRole('combobox', { name: 'Capacity after scale-up in US East' }).click();
		await phone.getByRole('option', { name: '4 instances 65ms, medium distribution' }).click();
		await checkInsets(phone, 'the form, 390 px');
		await phone.getByRole('heading', { name: 'Regional changes' }).evaluate((heading) => {
			window.scrollTo(0, window.scrollY + heading.getBoundingClientRect().top - 140);
		});
		await phone.waitForTimeout(300);
		await phone.screenshot({ path: path.join(outDir, '50-narrow-regions.png') });
		console.log('  50-narrow-regions.png');
	} finally {
		await browser.close();
	}
}

mkdirSync(outDir, { recursive: true });
console.log('Starting the dev server with Scheduled scaling on…');
const { server: devServer, origin } = await startDevServer();
try {
	console.log(`Writing to ${path.relative(process.cwd(), outDir) || '.'}:`);
	await takeScreenshots(origin);
	if (unanswered.size) {
		console.warn(`\nControl plane requests answered 404 (no fixture): ${[...unanswered].sort().join(', ')}`);
	}
	if (blocked.size) {
		console.log(`Blocked requests to: ${[...blocked].sort().join(', ')}`);
	}
	if (layoutProblems.length) {
		console.error(`\nLayout problems:\n  ${layoutProblems.join('\n  ')}`);
		process.exitCode = 1;
	}
} finally {
	devServer.kill();
}
