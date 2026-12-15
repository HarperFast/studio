import { expect, type Page, test } from '@playwright/test';
import { rememberAppSignIn } from './signInMarkers';

const me = (fabricRole: string, staffPermissions: string[]) => ({
	id: 'usr-me',
	email: 'me@harperdb.io',
	firstname: 'Mia',
	lastname: 'Admin',
	roles: {},
	fabricRole,
	staffPermissions,
});

const ADMIN_PERMISSIONS = ['region:read', 'staffGrant:manage', 'upgrade:read', 'user:read'];

const settings = {
	mode: 'off',
	modeSetBy: null,
	modeSetAt: null,
	refusedMode: null,
	settings: {},
	invalidSettings: null,
};

const ops = {
	id: 'usr-ops',
	email: 'ops@harperdb.io',
	firstname: 'Oz',
	lastname: 'Ops',
	status: 'ACTIVE',
	isVerified: true,
};
const nia = {
	id: 'usr-new',
	email: 'nia@harperdb.io',
	firstname: 'Nia',
	lastname: 'New',
	status: 'ACTIVE',
	isVerified: true,
};

async function mockCentralManager(page: Page, user: ReturnType<typeof me>) {
	const state = {
		grants: [{
			id: 'usr-ops:upgrade:run',
			userId: 'usr-ops',
			permission: 'upgrade:run',
			role: 'fabric_staff',
			grantedBy: 'me@harperdb.io',
			grantedAt: '2026-12-01T12:00:00.000Z',
		}],
		posted: [] as unknown[],
		deleted: [] as string[],
	};
	await rememberAppSignIn(page);
	await page.route(
		'**/*',
		(route) =>
			['fetch', 'xhr'].includes(route.request().resourceType())
				? route.fulfill({ status: 404, json: {} })
				: route.continue(),
	);
	await page.route('**/User/current', (route) => route.fulfill({ json: user }));
	await page.route('**/Admin/UpgradeSettings/', (route) => route.fulfill({ json: settings }));
	await page.route(/\/Admin\/User\/\?/, (route) => route.fulfill({ json: [nia] }));
	await page.route('**/Admin/User/usr-ops', (route) => route.fulfill({ json: ops }));
	await page.route('**/Admin/User/usr-new', (route) => route.fulfill({ json: nia }));
	await page.route('**/Admin/StaffPermissionGrant/', (route) => {
		if (route.request().method() === 'GET') { return route.fulfill({ json: state.grants }); }
		const body = route.request().postDataJSON() as { userId: string; permission: string };
		state.posted.push(body);
		const grant = {
			id: `${body.userId}:${body.permission}`,
			...body,
			role: 'fabric_staff',
			grantedBy: 'me@harperdb.io',
			grantedAt: new Date().toISOString(),
		};
		state.grants = [...state.grants, grant];
		return route.fulfill({ json: grant });
	});
	await page.route(/\/Admin\/StaffPermissionGrant\/\?userId=/, (route) => {
		const userId = new URL(route.request().url()).searchParams.get('userId');
		return route.fulfill({ json: state.grants.filter((grant) => grant.userId === userId) });
	});
	await page.route(/\/Admin\/StaffPermissionGrant\/[^/?]+$/, (route) => {
		const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!);
		state.deleted.push(id);
		const removed = state.grants.find((grant) => grant.id === id);
		state.grants = state.grants.filter((grant) => grant.id !== id);
		return route.fulfill({ json: removed });
	});
	await page.routeWebSocket('**/*', (socket) => socket.close());
	return state;
}

test('a staff admin grants an upgrade permission and removes one', async ({ page }, testInfo) => {
	const state = await mockCentralManager(page, me('fabric_admin', ADMIN_PERMISSIONS));
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/#/admin/staff-permissions');

	await expect(
		page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Staff Permissions' }),
	)
		.toBeVisible();
	const existing = page.getByRole('row', { name: 'usr-ops:upgrade:run' });
	await expect(existing.getByText('Oz Ops')).toBeVisible();
	await expect(existing.getByText('fabric_staff')).toBeVisible();

	await page.getByRole('button', { name: 'Grant a permission' }).click();
	const dialog = page.getByRole('dialog', { name: 'Grant a staff permission' });
	await dialog.getByLabel('Staff account').fill('nia');
	await dialog.getByRole('option', { name: /nia@harperdb.io/ }).click();
	await page.screenshot({ path: testInfo.outputPath('staff-permissions-grant.png') });
	await dialog.getByRole('button', { name: 'Grant' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('row', { name: 'usr-new:upgradePolicy:manage' }).getByText('Nia New')).toBeVisible();
	expect(state.posted).toEqual([{ userId: 'usr-new', permission: 'upgradePolicy:manage' }]);

	await existing.getByRole('button', { name: 'Remove upgrade:run from usr-ops' }).click();
	const confirm = page.getByRole('alertdialog', { name: 'Remove Run upgrades outside the cycle?' });
	await expect(confirm.getByText('Oz Ops')).toBeVisible();
	await confirm.getByRole('button', { name: 'Remove the permission' }).click();
	// The open dialog hides the table from the accessibility tree, so the row is looked for once it closes.
	await expect(confirm).toHaveCount(0);
	await expect(existing).toHaveCount(0);
	expect(state.deleted).toEqual(['usr-ops:upgrade:run']);
	await page.screenshot({ path: testInfo.outputPath('staff-permissions-after.png'), fullPage: true });
});

test('staff without staffGrant:manage get neither the rail item nor the page', async ({ page }) => {
	await mockCentralManager(
		page,
		me('fabric_staff', ['region:read', 'upgrade:read', 'upgradePolicy:manage', 'user:read']),
	);
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/#/admin/staff-permissions');
	await expect(page).toHaveURL(/#\/admin\/regions$/);
	const rail = page.getByRole('navigation', { name: 'Admin sections' });
	await expect(rail.getByRole('link', { name: 'Upgrades' })).toBeVisible();
	await expect(rail.getByRole('link', { name: 'Staff Permissions' })).toHaveCount(0);
});
