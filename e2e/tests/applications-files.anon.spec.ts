import { expect, type Page, test } from '@playwright/test';
import { applicationsOnDisk, openFile, treeRow } from './mockApplications';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation } from './mockStudio';
import { replaceEditorText } from './monaco';

const helpers = 'export const helper = 1;\n';
const shop = () =>
	applicationsOnDisk({ 'shop/helpers.js': helpers, 'shop/resources.js': 'export const version = 1;\n' });

test.beforeEach(({ page }) => mockSignedInStudio(page));

const pickFromRow = async (page: Page, name: string, item: string) => {
	await treeRow(page, name).click({ button: 'right' });
	await page.getByRole('menuitem', { name: item }).click();
};
const toast = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text });
const written = (file: string, text: string) => ({
	operation: 'set_component_file',
	project: 'shop',
	file,
	encoding: 'base64',
	payload: Buffer.from(text).toString('base64'),
	replicated: true,
});
const helpersDropped = { operation: 'drop_component', project: 'shop', file: 'helpers.js', replicated: true };
const changes = (operations: Operation[]) =>
	operations.filter(({ operation }) => ['set_component_file', 'drop_component'].includes(operation));

test('renames a file only once its copy is written, and brings its unsaved edit along', async ({ page }) => {
	const disk = shop();
	const operations = await connectToCluster(page, disk.answers);

	const editor = await openFile(page, 'shop/helpers.js', 'helper = 1');
	await replaceEditorText(editor, 'export const helper = 2;\n');
	await pickFromRow(page, 'helpers.js*', 'Rename');
	const dialog = page.getByRole('dialog', { name: 'Rename File' });
	await dialog.getByLabel('Name').fill('utils.js');
	disk.readOnly = true;
	await dialog.getByRole('button', { name: 'Rename' }).click();
	await expect(toast(page, 'Rename Failed')).toBeVisible();
	expect(changes(operations)).toEqual([written('utils.js', helpers)]);

	disk.readOnly = false;
	await dialog.getByRole('button', { name: 'Rename' }).click();
	await expect(treeRow(page, 'utils.js*')).toBeVisible();
	await expect(editor).toContainText('helper = 2');
	await expect(treeRow(page, /^helpers\.js/)).toHaveCount(0);
	expect(changes(operations).slice(1)).toEqual([written('utils.js', helpers), helpersDropped]);
});

test('deletes the file that was right-clicked, and only once confirmed', async ({ page }) => {
	const operations = await connectToCluster(page, shop().answers);

	const editor = await openFile(page, 'shop/resources.js', 'version = 1');
	await pickFromRow(page, 'helpers.js', 'Delete');
	const dialog = page.getByRole('dialog', { name: 'Delete File' });
	await expect(dialog).toContainText('shop/helpers.js');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await treeRow(page, 'resources.js').click();
	await expect(editor).toContainText('version = 1');
	expect(changes(operations)).toEqual([]);

	await pickFromRow(page, 'helpers.js', 'Delete');
	await dialog.getByRole('button', { name: 'Delete File' }).click();
	await expect(toast(page, 'Delete completed!')).toBeVisible();
	expect(changes(operations)).toEqual([helpersDropped]);
	await expect(treeRow(page, 'resources.js')).toBeVisible();
	await expect(treeRow(page, 'helpers.js')).toHaveCount(0);
});

test('uploads a file over one of the same name only once told to', async ({ page }) => {
	const operations = await connectToCluster(page, shop().answers);
	const upload = async (files: Record<string, string>) => {
		const chooser = page.waitForEvent('filechooser');
		await page.getByText('Drag and drop to upload').click();
		await (await chooser).setFiles(
			Object.entries(files).map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })),
		);
	};

	await page.goto(`${clusterPath}/apps?open=shop/resources.js`);
	await upload({ 'helpers.js': 'export const helper = 3;\n', 'notes.txt': 'Restock on Friday\n' });
	const dialog = page.getByRole('alertdialog', { name: 'Overwrite existing items?' });
	await expect(dialog).toContainText('shop/helpers.js');
	expect(changes(operations)).toEqual([]);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(toast(page, 'helpers.js already exists')).toBeVisible();
	await expect(treeRow(page, 'notes.txt')).toBeVisible();
	expect(changes(operations)).toEqual([written('notes.txt', 'Restock on Friday\n')]);

	await upload({ 'helpers.js': 'export const helper = 3;\n' });
	await dialog.getByRole('button', { name: 'Overwrite 1 file' }).click();
	await expect(toast(page, 'Uploaded 1 file!')).toBeVisible();
	expect(changes(operations).slice(1)).toEqual([written('helpers.js', 'export const helper = 3;\n')]);
});
