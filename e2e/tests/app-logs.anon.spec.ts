import { expect, type Locator, type Page, test } from '@playwright/test';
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

async function openApplications(page: Page, logs: () => Line[], configuration = {}) {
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
		get_configuration: configuration,
		get_components: {
			name: 'components',
			entries: [
				{ name: 'orders', entries: [{ name: 'resources.js', size: 40 }] },
				{ name: 'billing', package: 'npm:billing', entries: [{ name: 'README.md', size: 40 }] },
			],
		},
	};
	await page.route('**/app-logs-operations/**', route => {
		const body = route.request().postDataJSON();
		if (body.operation === 'read_log') {
			reads.push({ ...body, accept: route.request().headers().accept });
			return route.fulfill({ json: logs() });
		}
		if (body.operation === 'get_component_file') {
			const message = body.file.endsWith('.md')
				? Array.from({ length: 80 }, (_, index) => `Paragraph ${index}`).join('\n\n')
				: 'export class Orders extends Resource {}\n';
			return route.fulfill({ json: { message, size: message.length } });
		}
		return route.fulfill({ json: operations[body.operation] ?? [] });
	});

	await page.goto('/#/org-logs/clu-app-logs/apps');
	return { reads, panel: page.getByRole('region', { name: 'Logs', exact: true }) };
}

const tray = (page: Page) => page.locator('#file-explorer-sidebar');

async function openResourcesFile(page: Page, logs: () => Line[], configuration = {}) {
	const opened = await openApplications(page, logs, configuration);
	await tray(page).locator('.rct-tree-item-li', { hasText: 'orders' }).locator('.rct-tree-item-arrow').click();
	await tray(page).getByText('resources.js', { exact: true }).click();
	await expect(page.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 40_000 });
	return opened;
}

async function openImportedApplication(page: Page) {
	const opened = await openApplications(page, () => []);
	await tray(page).locator('.rct-tree-item-li', { hasText: 'Imported Applications' }).locator('.rct-tree-item-arrow')
		.click();
	await tray(page).getByText('billing', { exact: true }).click();
	await expect(page.getByText('Paragraph 0', { exact: true })).toBeVisible({ timeout: 40_000 });
	return opened;
}

const toggle = (page: Page) => page.getByRole('button', { name: 'Logs', exact: true });

async function expectMenusBesideLogs(page: Page, widths: number[]) {
	for (const width of widths) {
		await page.setViewportSize({ width, height: 900 });
		await expect.poll(async () => {
			const menu = (await page.getByRole('button', { name: 'Application', exact: true }).boundingBox())!;
			return menu.x + menu.width - (await toggle(page).boundingBox())!.x;
		}, { message: `the Application menu at ${width}px` }).toBeLessThanOrEqual(1);
	}
}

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

test("an imported application's menus all show beside the Logs button", async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('ApplicationsSidebarWidth', '320'));
	await openImportedApplication(page);
	await expectMenusBesideLogs(page, [880, 960, 1024]);
});

test('the menus of an application with a private database copy all show beside the Logs button', async ({ page }) => {
	await openResourcesFile(page, () => [], { orders: { branchedDatabases: true } });
	await expect(tray(page)).toHaveCSS('width', '224px');
	const label = page.getByRole('button', { name: 'Private copy: all databases except system' });
	await expect(label).toBeVisible();
	await expectMenusBesideLogs(page, [860, 944, 960, 1024, 1070]);
	await page.setViewportSize({ width: 1280, height: 900 });
	const text = label.getByText('Private copy');
	await expect.poll(() => text.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
});

test('the focus outline on the menus is not cut off', async ({ page }) => {
	await openImportedApplication(page);
	for (const name of ['Directory', 'Application']) {
		await page.getByRole('button', { name, exact: true }).focus();
		await page.keyboard.press('Shift+Tab');
		await page.keyboard.press('Tab');
		const cut = await page.getByRole('button', { name, exact: true }).evaluate(button => {
			const { boxShadow, outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(button);
			const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
			const clip = button.parentElement!.getBoundingClientRect();
			const box = button.getBoundingClientRect();
			return outlineStyle === 'none' || !boxShadow.includes('inset') || box.top - reach < clip.top
				|| box.right + reach > clip.right
				|| box.bottom + reach > clip.bottom || box.left - reach < clip.left;
		});
		expect(cut).toBe(false);
	}
});

test('closing the panel leaves a README where it was', async ({ page }) => {
	const { panel } = await openImportedApplication(page);
	await toggle(page).click();
	const content = page.locator('.applications-content');
	await content.evaluate(element => element.scrollTo({ top: 600, behavior: 'instant' }));
	await panel.getByRole('button', { name: 'Close logs' }).click();
	await expect(panel).toHaveCount(0);
	expect(await content.evaluate(element => element.scrollTop)).toBe(600);
	await expect(toggle(page)).toBeFocused();
});

test('a very short window keeps the editor, and the way to close the panel', async ({ page }) => {
	const { panel } = await openResourcesFile(page, () => [line('order 1182 took 2.4 s', 'node-a')]);
	await toggle(page).click();
	await page.setViewportSize({ width: 1000, height: 240 });
	// The page handles a resize a moment after the call returns.
	await expect.poll(async () => (await panel.boundingBox())!.height).toBeLessThan(60);
	const navigation = (await page.locator('.studio-subnav').boundingBox())!;
	const editor = (await page.locator('.applications-content').boundingBox())!;
	const close = (await panel.getByRole('button', { name: 'Close logs' }).boundingBox())!;
	expect(editor.height).toBeGreaterThanOrEqual(50);
	expect(close.y).toBeGreaterThanOrEqual(navigation.y + navigation.height);
	expect(close.y + close.height).toBeLessThanOrEqual(240);
	await toggle(page).click({ timeout: 3000 });
	await expect(panel).toHaveCount(0);
	await toggle(page).click({ timeout: 3000 });
	await expect(panel).toBeVisible();
	await page.setViewportSize({ width: 1000, height: 900 });
	await expect.poll(async () => (await panel.boundingBox())!.height).toBe(280);
});

/** At the latest line the notice belongs above the list, and `message` is in full view below the column headings. */
async function expectNoticeOffTheList(panel: Locator, message: string) {
	const notice = panel.getByText(/Some lines before the latest may be missing/);
	await expect(notice).toHaveText('Some lines before the latest may be missing · Updates every 5 seconds');
	await expect(panel.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);
	expect(await notice.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
	const box = (await notice.boundingBox())!;
	const list = (await panel.locator('[data-slot="table-container"]').boundingBox())!;
	const headings = (await panel.getByRole('columnheader', { name: 'Message' }).boundingBox())!;
	const text = (await panel.getByText(message, { exact: true }).first().boundingBox())!;
	expect(box.y + box.height).toBeLessThanOrEqual(list.y);
	expect(text.y).toBeGreaterThanOrEqual(headings.y + headings.height);
	expect(text.y + text.height).toBeLessThanOrEqual(list.y + list.height);
}

for (
	const [order, width, height] of [
		['newest', 1024, 330],
		['oldest', 1024, 330],
		['newest', 375, 812],
		['oldest', 375, 812],
	] as const
) {
	test(`the missing-lines notice stays off the latest line at ${width}x${height}, ${order} first`, async ({ page }) => {
		await page.addInitScript(([oldestFirst]) => {
			localStorage.setItem('LogsOrderReversed', String(oldestFirst));
			localStorage.setItem('ApplicationsLogPanelHeight', '160');
		}, [order === 'oldest']);
		const batch = (name: string, start: number) =>
			Array.from({ length: 100 }, (_, index) => line(`${name} ${index}`, 'node-a', start - index * 10));
		let logs = batch('earlier', -10_000);
		await page.setViewportSize({ width, height });
		const { panel } = await openResourcesFile(page, () => logs);
		if (width < 768) { await page.getByRole('button', { name: 'Close sidebar' }).click(); }
		await toggle(page).click();
		// By keyboard, because a development build's own tools float over the corners of a window this small.
		await panel.getByRole('button', { name: `Expand log ${order === 'newest' ? 1 : 100}`, exact: true }).press('Enter');
		logs = batch('later', 0);
		await expect(panel.getByText('Some lines before the latest may be missing.')).toBeVisible();
		await panel.getByRole('button', { name: 'Jump to latest' }).press('Enter');
		await expectNoticeOffTheList(panel, 'later 0');
	});
}

test('the missing-lines notice stays off a list that fits its panel, oldest first', async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem('LogsOrderReversed', 'true');
		localStorage.setItem('ApplicationsLogPanelHeight', '380');
	});
	await page.setViewportSize({ width: 1280, height: 900 });
	let logs = [line('second error', 'node-a', -1000), line('first error', 'node-a', -2000)];
	const { panel } = await openResourcesFile(page, () => logs);
	await toggle(page).click();
	await panel.getByRole('button', { name: 'Expand log 2', exact: true }).click();
	logs = [];
	await expectNoticeOffTheList(panel, 'first error');
});
