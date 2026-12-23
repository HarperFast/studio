import { expect, type Locator, type Page, test } from '@playwright/test';
import { cluster, clusterPath, connectToCluster, mockSignedInStudio, readOperation } from './mockStudio';

const noDeployments = { list_deployments: { deployments: [], total: 0 } };

const menu = (page: Page) => page.getByRole('navigation', { name: 'Configuration pages' });
const entry = (page: Page, name: string) => menu(page).getByRole('link', { name, exact: true });

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('every entry in the Config menu opens its page', async ({ page }) => {
	await page.route('**/Domain/?organizationId=*', route => route.fulfill({ json: [] }));
	await connectToCluster(page, {
		...noDeployments,
		list_certificates: [],
		list_ssh_keys: [],
		get_ssh_known_hosts: { known_hosts: null },
		list_secrets: { secrets: [], custody_fingerprint: null },
		list_oidc_trust: { policies: [] },
		list_waf_rules: [],
	});
	await page.goto(`${clusterPath}/config`);

	const heading = (name: string) => page.getByRole('heading', { name, exact: true });
	const pages: [name: string, landmark: Locator][] = [
		['Domains', page.getByLabel('New Domain Name')],
		['Certificates', page.getByRole('columnheader', { name: 'Certificate Name' })],
		['Backups', heading('Backups')],
		['Users', page.getByRole('searchbox', { name: 'Filter users' })],
		['Roles', page.getByRole('columnheader', { name: 'Super User' })],
		['SSH Keys', page.getByRole('textbox', { name: 'Known Hosts' })],
		['Secrets', page.getByRole('link', { name: 'Secrets Docs' })],
		['Trust Policies', heading('Trust Policies')],
		['Firewall', heading('Firewall')],
		['Deployments', page.getByText('No deployments yet.')],
		['Deploy from GitHub', heading('Deploy from GitHub')],
		['Previews', heading('Previews')],
		['Scheduled Jobs', heading('Scheduled jobs')],
		['AI Models', heading('AI Models')],
		['MCP Server', heading('MCP Server')],
		['Overview', heading('Instance Config')],
	];
	for (const [name, landmark] of pages) {
		await test.step(name, async () => {
			await entry(page, name).click();
			await expect(landmark).toBeVisible();
		});
	}
});

test('a cluster on an older Harper is offered only the pages that version can serve', async ({ page }) => {
	const version = '5.0.9';
	await page.route(
		`**/Cluster/${cluster.id}`,
		route => route.fulfill({ json: { ...cluster, instances: [{ ...cluster.instances[0], version }] } }),
	);
	await connectToCluster(page, { registration_info: { version } });
	await page.goto(`${clusterPath}/config`);

	// Domains waits for the cluster's record, the last thing that could add an entry.
	await expect(entry(page, 'Domains')).toBeVisible();
	await expect(entry(page, 'Users')).toBeVisible();
	for (const name of ['Backups', 'Secrets', 'Deployments', 'AI Models']) {
		await expect(entry(page, name)).toBeHidden();
	}
});

test('a role allowed only deployments lands on them from a link to another page, and is offered no other', async ({ page }) => {
	const operations = ['user_info', 'registration_info', 'list_deployments', 'get_deployment'];
	const role = { role: 'deployer', permission: { super_user: false, operations } };
	await connectToCluster(page, { ...noDeployments, user_info: { username: 'deployer', active: true, role } });
	await page.route(
		'**/fixture-operations/**',
		route =>
			operations.includes(readOperation(route.request()).operation) ? route.fallback() : route.fulfill({
				status: 403,
				json: { error: 'This operation is not authorized due to role restrictions and/or invalid database items' },
			}),
	);
	await page.goto(`${clusterPath}/config/users`);

	await expect(page.getByText('No deployments yet.')).toBeVisible();
	await expect(page).toHaveURL(/\/config\/deployments$/);
	await expect(menu(page).getByRole('link')).toHaveText(['Deployments']);
});
