import { expect, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { monacoEditor, replaceEditorText } from './monaco';

test('a write asks first, and is sent once, only when it is confirmed', async ({ page }) => {
	await mockSignedInStudio(page);
	const operations = await connectToCluster(page, {
		delete: { message: '1 of 1 record successfully deleted', deleted_hashes: ['ord-1'], skipped_hashes: [] },
	});
	const write = { operation: 'delete', database: 'shop', table: 'orders', hash_values: ['ord-1'] };
	const send = page.getByRole('button', { name: 'Send', exact: true });
	const confirm = page.getByRole('alertdialog', { name: 'Run delete on this cluster?' });
	await page.goto(`${clusterPath}/operations`);
	await expect(page.getByRole('heading', { name: 'Operations API' })).toBeVisible();
	await replaceEditorText(monacoEditor(page.locator('body')), JSON.stringify(write));

	await send.click();
	await expect(confirm).toContainText(JSON.stringify(write));
	await page.keyboard.press('Escape');
	await expect(confirm).toBeHidden();
	await send.click();
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirm).toBeHidden();
	await send.click();
	await confirm.getByRole('button', { name: 'Run delete' }).click();

	await expect(page.getByRole('region', { name: 'Result of delete' }))
		.toContainText('1 of 1 record successfully deleted');
	expect(operations.filter(({ operation }) => operation === 'delete')).toEqual([write]);
});
