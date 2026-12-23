import { expect, test } from '@playwright/test';
import { applicationsOnDisk, treeRow } from './mockApplications';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation, readOperation } from './mockStudio';

const reference = '@acme/storefront@1.2.0';
const failedId = '3f6f0c1e-7a52-4b0e-9d57-0c8e5f2a1b63';
const event = (name: string, data: object) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const started = `: stream open\n\n${event('phase', { phase: 'prepare', status: 'start' })}`;
const refused = started + event('error', {
	message: `Failed to download package ${reference}: npm error code E404`,
	code: 500,
	phase: 'prepare',
	deployment_id: failedId,
});
const deployed = started + event('done', {
	result: {
		message: 'Successfully deployed: storefront, activating it on each other node in turn',
		replicated: [],
		restartJobId: 'job-rollout',
		deployment_id: '7d1b9a34-5c0f-4f7e-8a21-6e3b0d94c7f5',
		status: 'rolling_out',
		certification: 'certified',
	},
});

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a package that fails to import says why on its form, and imports from there on a second try', async ({ page }) => {
	const disk = applicationsOnDisk({ 'shop/resources.js': 'export const version = 1;\n' }, { storefront: reference });
	await connectToCluster(page, {
		...disk.answers,
		get_job: ({ id }: Operation) => id === 'job-rollout' ? [{ id, status: 'COMPLETE', result: { activated: [] } }] : [],
	});
	let published = false;
	const deploys: Operation[] = [];
	// Harper streams how a deploy is going, which the answers above can't.
	await page.route('**/fixture-operations/**', async route => {
		if (!route.request().headers().accept?.includes('text/event-stream')) {
			return route.fallback();
		}
		deploys.push(readOperation(route.request()));
		if (published) {
			disk.files['storefront/package.json'] = '{ "name": "@acme/storefront" }\n';
		}
		await route.fulfill({ contentType: 'text/event-stream', body: published ? deployed : refused });
	});
	const submit = page.getByRole('button', { name: 'Import Application' });

	await page.goto(`${clusterPath}/apps`);
	await treeRow(page, 'New Application').click();
	await page.getByRole('tab', { name: 'Import' }).click();
	await page.getByRole('tab', { name: 'NPM' }).click();
	await page.getByLabel('Name', { exact: true }).fill('storefront');
	await page.getByLabel('NPM Package Reference').fill(reference);
	await submit.click();
	const failure = page.getByRole('alert').filter({ hasText: 'Failed to import storefront' });
	await expect(failure).toContainText('npm error code E404');
	await expect(failure.getByRole('link', { name: "View this deployment's record" }))
		.toHaveAttribute('href', new RegExp(failedId));

	published = true;
	await submit.click();
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'storefront deployed and healthy' }))
		.toBeVisible();
	await expect(page.getByText('Imported applications are read-only')).toBeVisible();
	const deploy = {
		operation: 'deploy_component',
		package: reference,
		project: 'storefront',
		replicated: true,
		restart: 'rolling',
	};
	expect(deploys).toEqual([deploy, deploy]);
});
