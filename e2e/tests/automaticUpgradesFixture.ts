import type { Page, Route } from '@playwright/test';
import { rememberAppSignIn } from './signInMarkers';

/** The one organization and cluster the automatic-upgrade specs run against; central manager is mocked whole. */
export const organizationId = 'org-fixture';
export const clusterId = 'clu-stage';

export const clusters = [
	{
		id: 'clu-stage',
		name: 'Staging',
		organizationId,
		status: 'RUNNING',
		abbreviatedName: 'staging',
		plans: [{ planId: 'free', regionId: 'us-1' }],
		instances: [{ id: 'ins-one', name: 'ins-one', status: 'RUNNING', version: '5.6.1' }],
	},
	{
		id: 'clu-prod',
		name: 'Production',
		organizationId,
		status: 'RUNNING',
		abbreviatedName: 'production',
		plans: [{ planId: 'free', regionId: 'us-1' }],
		instances: [{ id: 'ins-two', name: 'ins-two', status: 'RUNNING', version: '5.6.1' }],
	},
];

/** Central manager's answer to a refused request: the status, and the message it words for customers. */
export const refusal = (route: Route, status: number, message: string) =>
	route.fulfill({ status, json: { error: message } });

/**
 * Signs in a user who is `role` in the fixture organization, answers every other request 404 (a central manager
 * without the automatic-upgrade routes), and closes every WebSocket. Specs add the routes they serve on top: the last
 * route registered for a URL wins.
 */
export async function signedInCentralManager(page: Page, role: 'admin' | 'member') {
	await rememberAppSignIn(page);
	await page.route(
		'**/*',
		(route) =>
			['fetch', 'xhr'].includes(route.request().resourceType())
				? route.fulfill({ status: 404, json: { error: 'Not found' } })
				: route.continue(),
	);
	await page.route('**/User/current', (route) =>
		route.fulfill({
			json: {
				id: 'usr-fixture',
				email: 'taylor@example.test',
				firstname: 'Taylor',
				lastname: 'River',
				fabricRole: 'least_privileged',
				staffPermissions: [],
				roles: {
					[organizationId]: {
						organizationId,
						organizationName: 'Fixture',
						role,
						permission: { super_user: role === 'admin' },
						organization: {
							update: role === 'admin',
							delete: false,
							roles: { view: role === 'admin', create: false, update: false, delete: false },
							clusters: { view: true, create: false, update: role === 'admin', delete: false, resources: [] },
						},
					},
				},
			},
		}));
	await page.route(
		`**/Organization/${organizationId}`,
		(route) => route.fulfill({ json: { id: organizationId, name: 'Fixture', subdomain: 'fixture', clusters } }),
	);
	for (const cluster of clusters) {
		await page.route(`**/Cluster/${cluster.id}`, (route) => route.fulfill({ json: cluster }));
	}
	await page.route('**/SystemStatus/**', (route) => route.fulfill({ json: [] }));
	// The clusters list reads these; empty lists keep its own "Not found" toasts out of the screenshots.
	await page.route(
		(url) => ['/Region/', '/OrganizationRegion/'].includes(url.pathname),
		(route) => route.fulfill({ json: [] }),
	);
	await page.routeWebSocket('**/*', (socket) => socket.close());
}

/** Serves `GET /UpgradeSchedule/` for the fixture organization: automatic upgrades are on for it. */
export async function upgradesOn(page: Page, schedule: Record<string, unknown> = {}) {
	await page.route(
		(url) => url.pathname === '/UpgradeSchedule/',
		(route) =>
			route.fulfill({
				json: {
					organizationId,
					track: 'standard',
					hold: null,
					slot: { week: 2, weekday: 2, startHourUtc: 15, offHours: false },
					nextCycle: null,
					upcoming: [],
					blackouts: [],
					...schedule,
				},
			}),
	);
}
