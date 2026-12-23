import { expect, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation, Refusal } from './mockStudio';

const KEPT = 'a1a1a1a1-0000-4000-8000-000000000001';
const LIVE = 'b2b2b2b2-0000-4000-8000-000000000002';
const ACTIVATION = 'c3c3c3c3-0000-4000-8000-000000000003';

const record = (deployment_id: string, hoursAgo: number, more: object = {}) => ({
	deployment_id,
	project: 'shop-api',
	package_identifier: 'github:example/shop-api',
	status: 'success',
	origin_node: 'node-a',
	restart_mode: 'rolling',
	started_at: Date.now() - hoursAgo * 3_600_000,
	completed_at: Date.now() - hoursAgo * 3_600_000,
	user: 'admin',
	activated_from: null,
	...more,
});
const activation = (status: string) =>
	record(ACTIVATION, 0, { package_identifier: null, activated_from: KEPT, status });

const activated = {
	message: 'Successfully deployed: shop-api, activating it on each other node in turn',
	deployment_id: ACTIVATION,
	status: 'rolling_out',
	restartJobId: 'job-1',
	certification: 'certified',
};

test('a roll back makes the earlier release live on every node, and closing and opening its page cannot send it twice', async ({ page }) => {
	await mockSignedInStudio(page);
	const records = [record(LIVE, 1), record(KEPT, 24)];
	const nodes = {
		'node-a.example.test': { live: LIVE, kept: KEPT },
		'node-b.example.test': { live: LIVE, kept: KEPT },
	};
	let job: object = { id: 'job-1', status: 'IN_PROGRESS' };
	await connectToCluster(page, {
		list_deployments: ({ project, offset, limit }) => {
			const found = records.filter((row) => !project || row.project === project);
			const from = Number(offset ?? 0);
			return { deployments: found.slice(from, from + Number(limit ?? found.length)), total: found.length };
		},
		get_deployment: ({ deployment_id: id }) =>
			records.find(({ deployment_id }) => deployment_id === id)
				?? new Refusal(400, `No deployment found with id '${id}'`),
		list_releases: ({ project, replicated }) => {
			const answers = Object.entries(nodes).map(([node, { live, kept }]) => {
				const release = { deployment_id: kept, state: 'kept', at: Date.now() - 3_600_000, size: 1_000 };
				const held = project === 'shop-api' ? { deployment_id: live, releases: [release] } : { releases: [] };
				return { node, components: [{ project, ...held }] };
			});
			return replicated ? { nodes: answers } : answers[0];
		},
		get_job: ({ id }) => id === 'job-1' ? [job] : [],
		get_components: { name: 'components', entries: [{ name: 'shop-api', entries: [], status: { status: 'healthy' } }] },
	});
	const activations: Operation[] = [];
	await page.route('**/fixture-operations/**', route => {
		const operation = route.request().postDataJSON();
		if (operation.operation !== 'deploy_component') {
			return route.fallback();
		}
		activations.push(operation);
		records.unshift(activation('rolling_out'));
		nodes['node-a.example.test'] = { live: KEPT, kept: LIVE };
		return route.fulfill({
			contentType: 'text/event-stream',
			body: `event: done\ndata: ${JSON.stringify({ result: activated })}\n\n`,
		});
	});

	await page.goto(`${clusterPath}/config/deployments`);
	const release = page.getByRole('cell', { name: 'a1a1a1a1', exact: true });
	const releasePage = page.getByRole('dialog', { name: 'Deployment' });
	await release.click();
	await releasePage.getByRole('button', { name: 'Roll back to this release' }).click();
	const confirmation = page.getByRole('alertdialog', { name: 'Roll shop-api back to this release?' });
	await confirmation.getByRole('button', { name: 'Roll back to this release' }).click();
	const activating = releasePage.getByRole('button', { name: 'Activating…' });
	await expect(activating).toBeDisabled();
	await releasePage.press('Escape');
	await release.click();
	await expect(releasePage).toContainText('Live on node-a.example.test.');
	await expect(activating).toBeDisabled();

	// The job Harper started for the other node ends.
	nodes['node-b.example.test'] = { live: KEPT, kept: LIVE };
	records[0] = activation('success');
	job = {
		...job,
		status: 'COMPLETE',
		result: { activated: [{ node: 'node-b.example.test', certification: 'certified' }] },
	};
	await expect(page.getByText('shop-api deployed and healthy')).toBeVisible();
	await expect(releasePage).toContainText('Live on every node.');
	expect(activations).toEqual([
		{ operation: 'deploy_component', project: 'shop-api', deployment_id: KEPT, replicated: true, restart: 'rolling' },
	]);
});
