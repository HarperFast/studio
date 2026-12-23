import { expect, type Page, test } from '@playwright/test';
import { connectToNodes } from './mockNodes';
import { clusterPath, mockSignedInStudio } from './mockStudio';

/** Two nodes that rotate their logs daily. As on real ones, `restart` takes a node down until the test brings it back. */
async function connectToRestartableNodes(page: Page) {
	const interval: Record<string, unknown> = { 'node-a': '1D', 'node-b': '1D' };
	const { sent, down } = await connectToNodes(page, {
		get_configuration: (_, node) => ({ logging: { rotation: { interval: interval[node] } } }),
		set_configuration: ({ logging_rotation_interval: changed, replicated }, node) => {
			const message = 'Configuration successfully set. You must restart Harper for new config settings to take effect.';
			interval[node] = changed;
			if (!replicated) {
				return { message };
			}
			const peer = node === 'node-a' ? 'node-b' : 'node-a';
			interval[peer] = changed;
			return { message, replicated: [{ message, requestId: 1, node: `${peer}.example.test` }] };
		},
		restart: (_, node) => {
			down.add(node);
			return { message: 'Restarting Harper. This may take up to 60 seconds.' };
		},
	});
	/** Jumps past Studio's waits until `check` passes. Shorter than a toast stays, so that no jump skips one. */
	const skipUntil = (check: () => unknown) =>
		expect(async () => {
			await page.clock.fastForward('00:05');
			await check();
		}).toPass({ intervals: [100], timeout: 30_000 });
	return {
		down,
		skipUntil,
		writes: () => sent.filter(({ operation }) => ['set_configuration', 'restart'].includes(operation)),
		/** Studio asks `node` whether it is back, hears nothing, and asks again. */
		waitsFor: (node: string) => {
			const asked = () => sent.filter(({ to, operation }) => to === node && operation === 'user_info').length;
			const before = asked();
			return skipUntil(() => expect(asked()).toBeGreaterThan(before + 1));
		},
	};
}

const restartOf = (node: string) => ({ to: node, operation: 'restart', replicated: false });

test.beforeEach(async ({ page }) => {
	await page.clock.install();
	await mockSignedInStudio(page);
});

test('a changed setting restarts one node first, and reaches the other only once that one is back', async ({ page }) => {
	const nodes = await connectToRestartableNodes(page);
	await page.goto(`${clusterPath}/config`);
	await page.getByRole('searchbox', { name: 'Find a setting' }).fill('rotation.interval');
	await page.getByRole('textbox', { name: 'Interval' }).fill('6H');
	await page.getByRole('button', { name: 'Review & Save (1)' }).click();
	const review = page.getByRole('alertdialog', { name: 'Save 1 change?' });
	await expect(review.getByRole('row', { name: 'logging.rotation.interval' })).toContainText('6H');
	await review.getByRole('button', { name: 'Save & Restart' }).click();

	const change = { operation: 'set_configuration', logging_rotation_interval: '6H' };
	const first = [{ to: 'node-b', ...change }, restartOf('node-b')];
	await expect.poll(nodes.writes).toEqual(first);
	await nodes.waitsFor('node-b');
	expect(nodes.writes()).toEqual(first);

	nodes.down.delete('node-b');
	const shared = { to: 'node-b', ...change, replicated: true };
	await nodes.skipUntil(() => expect(nodes.writes()).toEqual([...first, shared, restartOf('node-a')]));
	nodes.down.delete('node-a');
	const saved = page.getByText('Your configuration has been updated successfully!');
	await nodes.skipUntil(() => expect(saved).toBeVisible({ timeout: 100 }));
	await expect(page.getByRole('button', { name: 'Review & Save', exact: true })).toBeDisabled();
});

test('Restart takes down one node at a time, the next only once the last is back', async ({ page }) => {
	const nodes = await connectToRestartableNodes(page);
	await page.goto(`${clusterPath}/config`);
	const restart = page.getByRole('button', { name: 'Restart', exact: true });
	await restart.click();
	await expect.poll(nodes.writes).toEqual([restartOf('node-b')]);
	await nodes.waitsFor('node-b');
	expect(nodes.writes()).toEqual([restartOf('node-b')]);
	await expect(restart).toBeDisabled();

	nodes.down.delete('node-b');
	await nodes.skipUntil(() => expect(nodes.writes()).toEqual([restartOf('node-b'), restartOf('node-a')]));
	nodes.down.delete('node-a');
	const restarted = page.getByText('Cluster fully restarted!');
	await nodes.skipUntil(() => expect(restarted).toBeVisible({ timeout: 100 }));
	await expect(restart).toBeEnabled();
});

test('Cancel lets the node that is down come back, and leaves the next one running', async ({ page }) => {
	const nodes = await connectToRestartableNodes(page);
	await page.goto(`${clusterPath}/config`);
	await page.getByRole('button', { name: 'Restart', exact: true }).click();
	await expect.poll(nodes.writes).toEqual([restartOf('node-b')]);
	const progress = page.locator('[data-sonner-toast]').filter({ hasText: 'Restarting Instance 1 of 2' });
	await progress.getByRole('button', { name: 'Cancel' }).click();
	await nodes.waitsFor('node-b');

	nodes.down.delete('node-b');
	const cancelled = page.getByText('The restart was partially cancelled.');
	await nodes.skipUntil(() => expect(cancelled).toBeVisible({ timeout: 100 }));
	expect(nodes.writes()).toEqual([restartOf('node-b')]);
});
