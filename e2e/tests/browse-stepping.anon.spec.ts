import { expect, type Page, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { productsTable, tablesInHarper, threePagesOfProducts } from './mockTables';
import { chunkLoads, monacoEditor, replaceEditorText } from './monaco';

const productsPath = `${clusterPath}/databases/shop/products`;
const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });
const threePages = () => tablesInHarper({ shop: { products: productsTable(threePagesOfProducts()) } });

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('an unsaved edit is dropped only when the user says so, and Delete Record deletes the record stepped to', async ({ page }) => {
	const operations = await connectToCluster(page, threePages());
	await page.goto(productsPath);
	await cell(page, 'prod-20').click();
	const dialog = page.getByRole('dialog', { name: 'Edit Record' });
	const editor = monacoEditor(dialog);
	await expect(editor).toContainText('"Product 20"', chunkLoads);
	await replaceEditorText(editor, '[{ "id": "prod-20", "name": "Renamed", "stock": 19 }]');
	// Had Escape closed the editor, the next click would find no button.
	await page.keyboard.press('Escape');
	const next = dialog.getByRole('button', { name: 'Next record' });
	const question = page.getByRole('alertdialog', { name: 'Discard your unsaved changes?' });
	await next.click();
	await expect(question).toBeVisible();
	await question.getByRole('button', { name: 'Keep Editing' }).click();
	await expect(editor).toContainText('"Renamed"');
	await next.click();
	await question.getByRole('button', { name: 'Discard Changes' }).click();
	await expect(dialog.getByText('Record 21 of 45')).toBeVisible();
	await expect(editor).toContainText('"Product 21"');

	await dialog.getByRole('button', { name: 'Delete Record' }).click();
	await expect(page.getByText('Record deleted successfully')).toBeVisible();
	await expect(cell(page, 'prod-22')).toBeVisible();
	await expect(cell(page, 'prod-21')).toHaveCount(0);
	expect(operations.filter(({ operation }) => /^(insert|update|put|delete)$/.test(operation))).toEqual([
		{ operation: 'delete', database: 'shop', table: 'products', hash_values: ['prod-21'] },
	]);
});

test('someone who may only read steps from record to record, and is offered no way to change one', async ({ page }) => {
	const read = { read: true, insert: false, update: false, delete: false, attribute_permissions: [] };
	const permission = { super_user: false, shop: { tables: { products: read } } };
	await connectToCluster(page, {
		...threePages(),
		user_info: { username: 'casey', active: true, role: { id: 'support', role: 'support', permission } },
	});
	await page.goto(productsPath);
	await expect(cell(page, 'prod-20')).toBeVisible();
	await expect(page.getByRole('checkbox', { name: 'Select record' })).toHaveCount(0);
	await cell(page, 'prod-20').click();
	const dialog = page.getByRole('dialog', { name: 'View Record' });
	await expect(monacoEditor(dialog)).toContainText('"Product 20"', chunkLoads);
	for (const number of [21, 22]) {
		await dialog.getByRole('button', { name: 'Next record' }).click();
		await expect(monacoEditor(dialog)).toContainText(`"Product ${number}"`);
	}
	await expect(dialog.getByRole('button', { name: /Save Changes|Delete Record/ })).toHaveCount(0);
});
