import { expect, type Page, test } from '@playwright/test';
import { centralManager, mockAccount, staff } from './mockCentralManager';

// CI runs the unit tests in UTC, where they can't tell local time from it.
test.use({ timezoneId: 'America/New_York' });

const banner = (page: Page) => page.getByRole('region', { name: 'System notifications' });

test('a notice shows from the minute staff chose in their own time zone, keeps its window when corrected, and goes once deleted', async ({ page }) => {
	let notices: object[] = [];
	await page.clock.install({ time: '2026-01-16T02:58:00Z' });
	const writes = await mockAccount(page, {
		'GET /SystemStatus/': () => ({ json: notices }),
		'POST /SystemStatus/': (notice) => {
			notices = [{ ...notice, id: 'sta-new' }];
			return { status: 201, json: notices[0] };
		},
		'PATCH /SystemStatus/sta-new': (changes) => {
			notices = [{ ...notices[0], ...changes }];
			return { status: 204 };
		},
		'DELETE /SystemStatus/sta-new': () => {
			notices = [];
			return { json: true };
		},
	}, staff('fabric_support', 'systemStatus:write'));

	await page.goto('/#/admin/notifications');
	await page.getByRole('button', { name: 'New notification' }).click();
	const form = page.getByRole('dialog');
	await form.getByRole('combobox', { name: 'Type' }).click();
	await page.getByRole('option', { name: 'Maintenance' }).click();
	await form.getByLabel('Message').fill('Maintenance tonight');
	await form.getByLabel('Start (local time)').fill('2026-01-15T22:00');
	await form.getByLabel('End (local time)').fill('2026-07-01T09:30');
	await form.getByRole('button', { name: 'Create' }).click();
	await expect(page.getByRole('row').filter({ hasText: 'Maintenance tonight' })).toBeVisible();
	await expect(banner(page)).toBeHidden();
	await page.clock.fastForward('02:00');
	await expect(banner(page)).toContainText('Maintenance tonight');

	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await form.getByLabel('Message').fill('Maintenance is running late');
	await form.getByRole('button', { name: 'Save changes' }).click();
	await expect(banner(page)).toContainText('Maintenance is running late');

	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('button', { name: 'New notification' })).toBeVisible();
	await expect(page.getByText('Maintenance is running late')).toHaveCount(0);
	const notice = {
		type: 'maintenance',
		url: null,
		startAt: '2026-01-16T03:00:00.000Z',
		endAt: '2026-07-01T13:30:00.000Z',
	};
	expect(writes).toEqual([
		{ request: 'POST /SystemStatus/', body: { ...notice, message: 'Maintenance tonight' } },
		{ request: 'PATCH /SystemStatus/sta-new', body: { ...notice, message: 'Maintenance is running late' } },
		{ request: 'DELETE /SystemStatus/sta-new', body: null },
	]);
});

test('an outage notice reaches someone who is not signed in', async ({ page }) => {
	const outage = {
		id: 'sta-outage',
		type: 'error',
		message: 'Clusters in one region are unreachable.',
		url: null,
		startAt: null,
		endAt: null,
	};
	await centralManager({ answers: { 'GET /SystemStatus/': () => ({ json: [outage] }) } }).serve(page);
	await page.goto('/#/sign-in');
	await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
	await expect(banner(page)).toContainText(outage.message);
});
