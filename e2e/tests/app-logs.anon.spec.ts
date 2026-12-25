import { expect, type Page, test } from '@playwright/test';
import { rememberAppSignIn } from './signInMarkers';

type Line = { level: string; timestamp: string; node: string; thread: string; tags: string[]; message: string };

function line(message: string, node: string, offset = 0): Line {
	return {
		level: 'warn',
		timestamp: new Date(Date.now() + offset).toISOString(),
		node,
		thread: 'http/2',
		tags: [],
		message,
	};
}

async function openResourcesFile(page: Page, logs: () => Line[]) {
	const reads: Record<string, unknown>[] = [];
	await rememberAppSignIn(page);
	await page.addInitScript(() => {
		localStorage.setItem('Studio:PotentiallyAuthenticated:clu-app-logs', location.origin + '/app-logs-operations');
		localStorage.setItem('Studio:ExtensionsPrototype', JSON.stringify({ enabled: false, panelOpen: false }));
	});
	await page.route('**/*', route =>
		['fetch', 'xhr'].includes(route.request().resourceType())
			? route.fulfill({ status: 404, json: {} })
			: route.continue());
	const cluster = { id: 'clu-app-logs', name: 'Orders', organizationId: 'org-logs', status: 'RUNNING', instances: [] };
	const answers: Record<string, unknown> = {
		'**/User/current': {
			id: 'logs-user',
			email: 'logs@example.test',
			roles: { 'org-logs': { organizationName: 'Example', role: 'owner', permission: { super_user: true } } },
		},
		'**/Organization/org-logs': { id: 'org-logs', name: 'Example', clusters: [cluster] },
		'**/Cluster/clu-app-logs': cluster,
		'**/Region/**': [],
		'**/SystemStatus/**': [],
	};
	for (const [url, json] of Object.entries(answers)) {
		await page.route(url, route => route.fulfill({ json }));
	}
	await page.routeWebSocket('**/*', socket => socket.close());
	const operations: Record<string, unknown> = {
		user_info: { username: 'admin', role: { permission: { super_user: true } } },
		registration_info: { version: '5.4.6' },
		get_studio_configuration: { navigation: {}, pages: [] },
		get_status: { restartRequired: false },
		get_components: {
			name: 'components',
			entries: [{ name: 'orders', entries: [{ name: 'resources.js', size: 40 }] }],
		},
		get_component_file: { message: 'export class Orders extends Resource {}\n', size: 40 },
	};
	await page.route('**/app-logs-operations/**', route => {
		const body = route.request().postDataJSON();
		if (body.operation === 'read_log') {
			reads.push({ ...body, accept: route.request().headers().accept });
			return route.fulfill({ json: logs() });
		}
		return route.fulfill({ json: operations[body.operation] ?? [] });
	});

	await page.goto('/#/org-logs/clu-app-logs/apps');
	const tray = page.locator('#file-explorer-sidebar');
	await tray.locator('.rct-tree-item-li', { hasText: 'orders' }).locator('.rct-tree-item-arrow').click();
	await tray.getByText('resources.js', { exact: true }).click();
	await expect(page.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 40_000 });
	return { reads, panel: page.getByRole('region', { name: 'Logs', exact: true }) };
}

const toggle = (page: Page) => page.getByRole('button', { name: 'Logs', exact: true });

test("the log panel follows every node of a cluster without moving the editor's focus", async ({ page }) => {
	let logs = [line('order 1182 took 2.4 s', 'node-a'), line('card service refused', 'node-b', -4000)];
	const { reads, panel } = await openResourcesFile(page, () => logs);
	expect(reads).toHaveLength(0);

	await toggle(page).click();
	await expect(panel.getByText('Every instance in this cluster, not only this application')).toBeVisible();
	await expect(panel.getByText('node-a')).toBeVisible();
	await expect(panel.getByText('node-b')).toBeVisible();

	const editor = page.locator('.monaco-editor').first();
	await editor.click();
	logs = [line('order 1183 took 3.1 s', 'node-b', 1000), ...logs];
	await expect(panel.getByText('order 1183 took 3.1 s')).toBeVisible();
	expect(await editor.evaluate(element => element.contains(document.activeElement))).toBe(true);
	expect(reads.every(read => read.replicated === true && !String(read.accept).includes('event-stream'))).toBe(true);

	await panel.getByRole('button', { name: 'Close logs' }).click();
	await expect(toggle(page)).toBeFocused();
	const read = reads.length;
	await page.waitForTimeout(6000);
	expect(reads).toHaveLength(read);
});

test('the Logs button stays in reach beside a wide file tray', async ({ page }) => {
	await page.setViewportSize({ width: 768, height: 900 });
	await page.addInitScript(() => localStorage.setItem('ApplicationsSidebarWidth', '380'));
	const { panel } = await openResourcesFile(page, () => []);
	// Measured before the click, which would scroll a clipped button into view.
	const box = (await toggle(page).boundingBox())!;
	expect(box.x + box.width).toBeLessThanOrEqual(768);
	await toggle(page).click();
	await expect(panel).toBeVisible();
});

test('an expanded line fits a phone', async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 812 });
	const { panel } = await openResourcesFile(page, () => [line(`card service refused ${'x'.repeat(200)}`, 'node-b')]);
	await page.getByRole('button', { name: 'Close sidebar' }).click();
	await toggle(page).click();
	await panel.getByRole('button', { name: 'Expand log 1', exact: true }).click();
	const box = (await panel.getByLabel('Full log message').boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(375);
});
