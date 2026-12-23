import { expect, test, type WebSocketRoute } from '@playwright/test';
import { mockSignedInStudio } from './mockStudio';

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a new notice appears by itself, and a dismissed one stays away until its dismissal is undone', async ({ page }) => {
	const notices = [{ id: 'sta-maintenance', type: 'maintenance', message: 'Maintenance tonight' }];
	const sockets: WebSocketRoute[] = [];
	await page.route('**/SystemStatus/', route => route.fulfill({ json: notices }));
	await page.routeWebSocket('**/SystemStatus', (socket) => void sockets.push(socket));
	const banner = page.getByRole('region', { name: 'System notifications' });
	await page.goto('/#/org-fixture');
	await expect(banner).toContainText('Maintenance tonight');
	await banner.getByRole('button', { name: 'Dismiss notification' }).click();
	await expect(banner).toBeHidden();

	const incident = { id: 'sta-incident', type: 'incident', message: 'Elevated errors in one region' };
	notices.push(incident);
	await expect.poll(() => sockets.length).toBe(1);
	sockets[0].send(JSON.stringify({ type: 'put', id: incident.id, value: incident }));
	await expect(banner).toContainText('Elevated errors in one region');

	await page.reload();
	await expect(banner).toContainText('Elevated errors in one region');
	await expect(banner).not.toContainText('Maintenance tonight');

	await page.getByRole('button', { name: 'Notifications (1 unread)' }).click();
	await page.getByRole('link', { name: 'View all notifications' }).click();
	await page.getByRole('main').getByRole('button', { name: 'Undo' }).click();
	await expect(banner).toContainText('Maintenance tonight');
});
