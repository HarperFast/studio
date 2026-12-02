import { expect, type Locator, type Page, test } from '@playwright/test';
import { rememberAppSignIn } from './signInMarkers';

const cluster = {
	id: 'clu-fixture',
	name: 'Production',
	organizationId: 'org-fixture',
	status: 'RUNNING',
	abbreviatedName: 'production',
	// Not `self-hosted…`, so the key comes from central-manager's `/ClusterSecrets`, as on Fabric.
	plans: [{ planId: 'free', regionId: 'us-1' }],
	instances: [{ id: 'ins-one', name: 'ins-one', status: 'RUNNING', version: '5.4.0' }],
};

const secret = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	kid: 'fp-fixture',
	grants: [],
	metadata: {},
	unverified: false,
	updated_by: 'admin',
	__createdtime__: Date.now() - 86_400_000,
	__updatedtime__: Date.now() - 3_600_000,
	kid_matches_custody: true,
	...extra,
});

const component = (name: string) => ({ name, entries: [{ name: 'config.yaml', size: 120 }] });

async function serve(page: Page) {
	await rememberAppSignIn(page);
	await page.addInitScript(() => {
		localStorage.setItem('Studio:PotentiallyAuthenticated:clu-fixture', location.origin + '/secrets-test-operations');
		localStorage.setItem('Studio:ExtensionsPrototype', JSON.stringify({ enabled: false, panelOpen: false }));
	});
	await page.route(
		'**/*',
		route =>
			['fetch', 'xhr'].includes(route.request().resourceType())
				? route.fulfill({ status: 404, json: {} })
				: route.continue(),
	);
	await page.route('**/User/current', route =>
		route.fulfill({
			json: {
				id: 'usr-fixture',
				email: 'secrets@example.test',
				roles: {
					'org-fixture': { organizationName: 'Fixture', role: 'owner', permission: { super_user: true } },
				},
			},
		}));
	await page.route(
		'**/Organization/org-fixture',
		route => route.fulfill({ json: { id: 'org-fixture', name: 'Fixture', subdomain: 'fixture', clusters: [cluster] } }),
	);
	await page.route('**/Cluster/clu-fixture', route => route.fulfill({ json: cluster }));
	await page.route('**/Region/**', route => route.fulfill({ json: [] }));
	await page.route('**/SystemStatus/**', route => route.fulfill({ json: [] }));
	// Only a successful key read matters: the dialogs are never submitted, so nothing is encrypted against it.
	await page.route(
		'**/ClusterSecrets',
		route => route.fulfill({ json: { publicKey: 'fixture', fingerprint: 'fp-fixture' } }),
	);
	await page.routeWebSocket('**/*', socket => socket.close());
	await page.route('**/secrets-test-operations/**', route => {
		const { operation } = route.request().postDataJSON();
		const responses: Record<string, unknown> = {
			user_info: { username: 'admin', role: { permission: { super_user: true } } },
			registration_info: { version: '5.4.0' },
			get_studio_configuration: { navigation: {}, pages: [] },
			get_status: { restartRequired: false },
			list_roles: [],
			list_secrets: {
				custody_fingerprint: 'fp-fixture',
				secrets: [
					secret('DATABASE_URL', { processEnv: true }),
					secret('PAYMENTS_SIGNING_KEY', { grants: ['billing-service', 'checkout-web'] }),
					secret('SENDGRID_TOKEN', { grants: ['notifications'] }),
				],
			},
			get_components: {
				name: 'components',
				entries: [component('billing-service'), component('checkout-web'), component('notifications')],
			},
		};
		return route.fulfill({ json: responses[operation] ?? [] });
	});
}

/** Only a scroll container may hold content wider than the dialog; hidden overflow would hide a clipped control. */
async function expectNoHorizontalOverflow(dialog: Locator) {
	const report = await dialog.evaluate((root) => {
		const rootRect = root.getBoundingClientRect();
		const rootRight = rootRect.right;
		const clippedInside = (element: Element) => {
			for (let parent = element.parentElement; parent && parent !== root; parent = parent.parentElement) {
				if (
					['auto', 'scroll'].includes(getComputedStyle(parent).overflowX)
					&& parent.getBoundingClientRect().right <= rootRight + 1
				) {
					return true;
				}
			}
			return false;
		};
		const offending = [...root.querySelectorAll('*')].filter((element) =>
			element.getBoundingClientRect().right > rootRight + 1 && !clippedInside(element)
		);
		const outermost = (elements: Element[]) =>
			elements.filter((element) => !elements.some((other) => other !== element && other.contains(element)));
		const describe = (element: Element) => ({
			element: [
				element.tagName.toLowerCase(),
				...(typeof element.className === 'string' ? element.className.split(/\s+/).filter(Boolean).slice(0, 3) : []),
			].join('.'),
			right: Math.round(element.getBoundingClientRect().right),
			width: Math.round(element.getBoundingClientRect().width),
			text: (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60),
		});
		return {
			dialogLeft: Math.round(rootRect.left),
			dialogRight: Math.round(rootRight),
			viewportWidth: window.innerWidth,
			dialogScrollWidth: root.scrollWidth,
			dialogClientWidth: root.clientWidth,
			offendingCount: offending.length,
			outermost: outermost(offending).map(describe),
			preformatted: outermost(offending.filter((element) => getComputedStyle(element).whiteSpace === 'pre'))
				.map(describe),
		};
	});
	const details = JSON.stringify(report, null, 2);
	expect.soft(report.offendingCount, details).toBe(0);
	expect.soft(report.dialogScrollWidth, details).toBeLessThanOrEqual(report.dialogClientWidth);
	expect.soft(report.dialogLeft, details).toBeGreaterThanOrEqual(0);
	expect.soft(report.dialogRight, details).toBeLessThanOrEqual(report.viewportWidth);
}

async function openAddDialog(page: Page) {
	await page.goto('/#/org-fixture/clu-fixture/config/secrets');
	await expect(page.getByRole('cell', { name: 'PAYMENTS_SIGNING_KEY' })).toBeVisible();
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('heading', { name: 'Add Secret' })).toBeVisible();
	await dialog.getByLabel('Key').fill('STRIPE_API_KEY');
	await expect(dialog.getByRole('radio', { name: /Scoped to specific apps/ })).toBeChecked();
	return dialog;
}

test.beforeEach(async ({ page }) => {
	await serve(page);
});

test('add dialog fits its content in both delivery tiers', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	const dialog = await openAddDialog(page);
	await dialog.screenshot({ path: testInfo.outputPath('add-scoped-light.png') });
	await page.screenshot({ path: testInfo.outputPath('add-scoped-light-page.png') });
	await expectNoHorizontalOverflow(dialog);

	await dialog.getByRole('button', { name: /handle rotations/i }).click();
	await expect(dialog.getByText('secrets.subscribe', { exact: false })).toBeVisible();
	await dialog.screenshot({ path: testInfo.outputPath('add-scoped-rotation-light.png') });
	await expectNoHorizontalOverflow(dialog);

	await dialog.getByRole('radio', { name: /Environment variable/ }).click();
	await expect(dialog.getByRole('radio', { name: /Environment variable/ })).toBeChecked();
	await dialog.screenshot({ path: testInfo.outputPath('add-env-light.png') });
	await page.screenshot({ path: testInfo.outputPath('add-env-light-page.png') });
	await expectNoHorizontalOverflow(dialog);
});

test('add dialog fits its content in dark mode', async ({ page }, testInfo) => {
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.setViewportSize({ width: 1280, height: 900 });
	const dialog = await openAddDialog(page);
	await expect(page.locator('html')).toHaveClass(/\bdark\b/);
	await dialog.screenshot({ path: testInfo.outputPath('add-scoped-dark.png') });
	await page.screenshot({ path: testInfo.outputPath('add-scoped-dark-page.png') });
	await expectNoHorizontalOverflow(dialog);
});

test('add dialog fits its content on a narrow viewport', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const dialog = await openAddDialog(page);
	await dialog.screenshot({ path: testInfo.outputPath('add-scoped-narrow.png') });
	await page.screenshot({ path: testInfo.outputPath('add-scoped-narrow-page.png') });
	await expectNoHorizontalOverflow(dialog);

	await dialog.getByRole('button', { name: /handle rotations/i }).click();
	await expect(dialog.getByText('secrets.subscribe', { exact: false })).toBeVisible();
	await dialog.screenshot({ path: testInfo.outputPath('add-scoped-rotation-narrow.png') });
	await expectNoHorizontalOverflow(dialog);
});

test('edit dialog for a scoped secret fits its content', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto('/#/org-fixture/clu-fixture/config/secrets');
	await page.getByRole('cell', { name: 'PAYMENTS_SIGNING_KEY' }).click();
	await expect(page).toHaveURL(/#\/org-fixture\/clu-fixture\/config\/secrets\/PAYMENTS_SIGNING_KEY$/);
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('heading', { name: 'PAYMENTS_SIGNING_KEY' })).toBeVisible();
	await expect(dialog.getByText('billing-service')).toBeVisible();
	await dialog.screenshot({ path: testInfo.outputPath('edit-scoped-light.png') });
	await page.screenshot({ path: testInfo.outputPath('edit-scoped-light-page.png') });
	await expectNoHorizontalOverflow(dialog);

	await dialog.getByRole('radio', { name: /Environment variable/ }).click();
	await expect(dialog.getByText(/Re-enter the value above/)).toBeVisible();
	await dialog.screenshot({ path: testInfo.outputPath('edit-tier-change-light.png') });
	await expectNoHorizontalOverflow(dialog);
});
