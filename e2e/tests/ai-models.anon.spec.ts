import { expect, test } from '@playwright/test';
import { connectToNodes } from './mockNodes';
import { clusterPath, mockSignedInStudio } from './mockStudio';

const writer = (model: string) => ({ backend: 'openai', model, apiKey: 'fixture-key-1', requestTimeoutMs: 30_000 });
const drafts = { backend: 'anthropic', model: 'drafts-1', apiKey: 'fixture-key-2' };
const embedder = { backend: 'openai', model: 'embed-1', apiKey: 'fixture-key-3' };

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('changing one AI model reaches every node, and keeps the other models each one holds, with their saved keys', async ({ page }) => {
	const models: Record<string, unknown> = {
		'node-a': { generative: { default: writer('writer-1'), drafts } },
		'node-b': { generative: { default: writer('writer-1') }, embedding: { default: embedder } },
	};
	const { sent } = await connectToNodes(page, {
		get_configuration: (_, node) => ({ models: models[node] }),
		set_configuration: (operation, node) => {
			models[node] = operation.models;
			return {
				message: 'Configuration successfully set. You must restart Harper for new config settings to take effect.',
			};
		},
	});
	await page.goto(`${clusterPath}/config/ai-models`);
	const model = page.getByRole('listitem', { name: 'generative model default' });
	await model.getByRole('button', { name: 'Edit' }).click();
	const dialog = page.getByRole('dialog', { name: `Edit the generative model 'default'` });
	await dialog.getByLabel('Model', { exact: true }).fill('writer-2');
	await dialog.getByRole('button', { name: 'Save Model' }).click();

	await expect(page.getByText(`Saved the generative model 'default'.`)).toBeVisible();
	await expect(model).toContainText('writer-2');
	// The dialog promises that saving restarts nothing.
	const writes = sent.filter(({ operation }) => ['set_configuration', 'restart'].includes(operation));
	expect(writes.sort((a, b) => a.to.localeCompare(b.to))).toEqual([
		{ to: 'node-a', operation: 'set_configuration', models: { generative: { default: writer('writer-2'), drafts } } },
		{
			to: 'node-b',
			operation: 'set_configuration',
			models: { generative: { default: writer('writer-2') }, embedding: { default: embedder } },
		},
	]);
});
