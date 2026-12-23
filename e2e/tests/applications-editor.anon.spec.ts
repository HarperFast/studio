import { expect, type Page, test } from '@playwright/test';
import { applicationsOnDisk, openFile, treeRow } from './mockApplications';
import { connectToCluster, mockSignedInStudio, type Operation } from './mockStudio';
import { chunkLoads, replaceEditorText } from './monaco';

test.beforeEach(({ page }) => mockSignedInStudio(page));

const pick = async (page: Page, menu: RegExp, item: string) => {
	await page.getByRole('button', { name: menu }).click();
	await page.getByRole('menuitem', { name: item }).click();
};
const sent = (operations: Operation[], name: string) => operations.filter(({ operation }) => operation === name);

test('keeps an edit whose save was refused, then saves it and restarts to apply it', async ({ page }) => {
	// No line break to save: the config's browser reports Windows, where Studio can turn \n into \r\n.
	const disk = applicationsOnDisk({ 'shop/resources.js': 'export const version = 1;' });
	const operations = await connectToCluster(page, {
		...disk.answers,
		restart_service: { message: 'Restarting http', job_id: 'job-restart' },
	});
	const save = {
		operation: 'set_component_file',
		project: 'shop',
		file: 'resources.js',
		payload: 'export const version = 2;',
		replicated: true,
	};

	const editor = await openFile(page, 'shop/resources.js', 'version = 1');
	await replaceEditorText(editor, save.payload);
	await expect(treeRow(page, 'resources.js*')).toBeVisible();
	disk.readOnly = true;
	await page.keyboard.press('Control+s');
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'permission denied' })).toBeVisible();
	await expect(treeRow(page, 'resources.js*')).toBeVisible();

	disk.readOnly = false;
	await page.keyboard.press('Control+s');
	await expect(treeRow(page, 'resources.js')).toBeVisible();
	await expect(editor).toContainText('version = 2');
	expect(sent(operations, 'set_component_file')).toEqual([save, save]);

	await pick(page, /^Application$/, 'Restart');
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Restarting' })).toBeVisible();
	// The toast goes up before the request goes out.
	await expect.poll(() => sent(operations, 'restart_service')).toEqual([{
		operation: 'restart_service',
		service: 'http',
		replicated: true,
	}]);
});

test('keeps an unsaved edit with its file through opening another, adding one and a reload, until it is reverted', async ({ page }) => {
	const disk = applicationsOnDisk({
		'shop/helpers.js': 'export const helper = 1;\n',
		'shop/resources.js': 'export const version = 1;\n',
	});
	const operations = await connectToCluster(page, disk.answers);
	const unsaved = page.getByLabel('Unsaved changes');

	const editor = await openFile(page, 'shop/resources.js', 'version = 1');
	await replaceEditorText(editor, 'export const version = 2;\n');
	await expect(unsaved).toBeVisible();
	await treeRow(page, 'helpers.js').click();
	await expect(editor).toContainText('helper = 1');
	await expect(unsaved).toHaveCount(0);
	await replaceEditorText(editor, 'export const helper = 2;\n');

	await pick(page, /^File/, 'New File');
	const dialog = page.getByRole('dialog', { name: 'Add file' });
	await dialog.getByLabel('Name').fill('fresh.js');
	await dialog.getByRole('button', { name: 'Add file' }).click();
	await expect(treeRow(page, 'fresh.js')).toBeVisible();
	await expect(editor).not.toContainText('helper');
	await expect(unsaved).toHaveCount(0);

	await treeRow(page, 'resources.js*').click();
	await expect(editor).toContainText('version = 2');
	await page.reload();
	await expect(editor).toContainText('version = 2', chunkLoads);
	await treeRow(page, 'helpers.js*').click();
	await expect(editor).toContainText('helper = 2');
	await pick(page, /^File/, 'Revert');
	await expect(editor).toContainText('helper = 1');
	await expect(treeRow(page, 'helpers.js')).toBeVisible();
	await expect(treeRow(page, 'resources.js*')).toBeVisible();
	expect(sent(operations, 'set_component_file')).toEqual([
		{ operation: 'set_component_file', project: 'shop', file: 'fresh.js', payload: '', replicated: true },
	]);
});
