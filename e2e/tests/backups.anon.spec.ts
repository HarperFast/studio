import { expect, test } from '@playwright/test';
import { connectToNodes } from './mockNodes';
import { clusterPath, mockSignedInStudio, Refusal } from './mockStudio';

const backup = (timestamp: number, size: number) => ({ backup_id: 3, timestamp, size, file_count: 12, blobs: true });

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('deleting a backup reaches only its own node, and is called off if that backup has been replaced', async ({ page }) => {
	const kept: Record<string, Array<ReturnType<typeof backup>>> = {
		'node-a': [backup(1_780_000_000, 1_000_000)],
		'node-b': [backup(1_780_000_000, 1_000_000)],
	};
	const { sent } = await connectToNodes(page, {
		describe_all: { shop: {} },
		list_backups: ({ database }, node) =>
			database === 'shop'
				? kept[node]
				: new Refusal(
					404,
					`Database '${database}' is not loaded and has no backup repository at /harper/backup/${database}`,
				),
		delete_backup: ({ backup_id }, node) => {
			kept[node] = kept[node].filter((existing) => existing.backup_id !== backup_id);
			return { ok: true };
		},
	});
	const deletions = () => sent.filter(({ operation }) => operation === 'delete_backup');
	const card = (node: string) => page.getByRole('region', { name: `Backups on ${node}` });
	const row = card('node-b').getByRole('row', { name: 'Backup 3' });
	const deleteIt = async () => {
		await row.getByRole('button', { name: 'Delete' }).click();
		const confirmation = page.getByRole('dialog', { name: 'Are you sure you want to delete this backup?' });
		await confirmation.getByRole('button', { name: 'Delete' }).click();
	};
	await page.goto(`${clusterPath}/config/backups`);
	await expect(row.getByRole('cell', { name: '1 MB', exact: true })).toBeVisible();

	// Harper numbers backups from 1 again once every one is gone, so another can take this number.
	kept['node-b'] = [backup(1_780_086_400, 2_000_000)];
	await deleteIt();
	await expect(page.getByText(`Studio couldn't confirm backup 3 is still the one you chose, so it wasn't deleted.`))
		.toBeVisible();
	await expect(row.getByRole('cell', { name: '2 MB', exact: true })).toBeVisible();
	expect(deletions()).toEqual([]);

	await deleteIt();
	await expect(page.getByText(`Deleted backup 3 of 'shop' from node-b`)).toBeVisible();
	await expect(card('node-b')).toContainText(`No backups of 'shop' on this node yet.`);
	await expect(card('node-a').getByRole('row', { name: 'Backup 3' })).toBeVisible();
	expect(deletions()).toEqual([{ to: 'node-b', operation: 'delete_backup', database: 'shop', backup_id: 3 }]);
});
