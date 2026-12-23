import { expect, type Page, test } from '@playwright/test';
import { refusal } from './mockCentralManager';
import { mockClusterHosts } from './mockClusterHosts';
import { clusterPath, mockSignedInStudio } from './mockStudio';

async function openTerminate(page: Page, answer: () => { status?: number; json?: unknown }) {
	await page.route(
		'**/Cluster/clu-fixture',
		route => route.request().method() === 'DELETE' ? route.fulfill(answer()) : route.fallback(),
	);
	await page.goto(clusterPath);
	await expect(page.getByText('Signed in directly')).toBeVisible();
	await page.getByRole('button', { name: 'Cluster actions' }).click();
	await page.getByRole('menuitem', { name: 'Terminate', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Are you sure you want to terminate this cluster?' });
	return {
		name: dialog.getByRole('textbox', { name: 'To confirm, type Production below.' }),
		terminate: dialog.getByRole('button', { name: 'Terminate', exact: true }),
	};
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('terminating a cluster waits for its exact name, then leaves it on the list as Terminating', async ({ page }) => {
	const server = await mockClusterHosts(page, { signedIn: true });
	let deletes = 0;
	const { name, terminate } = await openTerminate(page, () => {
		deletes += 1;
		server.cluster = { ...server.cluster, status: 'TERMINATING' };
		return { json: { id: 'clu-fixture', workflowId: 'wf-fixture', status: 'TERMINATING' } };
	});
	await expect(terminate).toBeDisabled();
	await name.fill('Production');
	await expect(terminate).toBeEnabled();
	await name.fill('production');
	await expect(terminate).toBeDisabled();
	await name.fill('Production');
	await terminate.click();

	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Cluster termination started.' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'View progress for Production' })).toBeVisible();
	await expect(page.getByText('Terminating', { exact: true })).toBeVisible();
	expect(deletes).toBe(1);
	// Its hosts keep answering until they are torn down, so each is signed out of.
	await expect.poll(() => server.sentFor('logout').map(({ to }) => to).sort()).toEqual([
		'node-a',
		'node-b',
		'production',
	]);
});

test('a refused termination says why, and leaves the cluster open and signed in', async ({ page }) => {
	const server = await mockClusterHosts(page, { signedIn: true });
	const reason = 'Cluster cannot be deleted while updating';
	const { name, terminate } = await openTerminate(page, () => refusal(400, reason));
	await name.fill('Production');
	await terminate.click();

	await expect(page.locator('[data-sonner-toast]').filter({ hasText: reason })).toBeVisible();
	// Offered only while signed in, and out of reach until the dialog has closed.
	await expect(page.getByRole('link', { name: 'Enter cluster' })).toBeVisible();
	expect(server.sentFor('logout')).toEqual([]);
});
