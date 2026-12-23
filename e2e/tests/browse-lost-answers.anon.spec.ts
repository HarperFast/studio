import { expect, type Page, test } from '@playwright/test';
import {
	clusterPath,
	connectToCluster,
	mockSignedInStudio,
	type Operation,
	readOperation,
	Refusal,
} from './mockStudio';
import { productsTable, tablesInHarper } from './mockTables';
import { chunkLoads, monacoEditor, replaceEditorText } from './monaco';

const anvil = () => ({ id: 'prod-01', name: 'Anvil', stock: 3, note: 'Heavy' });
const productsPath = `${clusterPath}/databases/shop/products`;
const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });
const toast = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text });
const sent = (operations: Operation[], name: string) => operations.filter(({ operation }) => operation === name);

/** `take` does what Harper does with the operation named `lost`, whose answer never arrives: the connection drops. */
async function loseAnswerTo(
	page: Page,
	operations: Operation[],
	lost: string,
	take: (operation: Operation) => unknown,
) {
	await page.route('**/fixture-operations/**', async route => {
		const operation = readOperation(route.request());
		if (operation.operation !== lost) {
			return route.fallback();
		}
		operations.push(operation);
		take(operation);
		await route.abort('connectionreset');
	});
}

const dent = {
	operation: 'update',
	database: 'shop',
	table: 'products',
	records: [{ id: 'prod-01', note: 'Dented' }],
};

async function dentAnvil(page: Page) {
	await page.goto(productsPath);
	await cell(page, 'Anvil').click();
	const dialog = page.getByRole('dialog', { name: 'Edit Record' });
	await expect(monacoEditor(dialog)).toContainText('Heavy', chunkLoads);
	await replaceEditorText(monacoEditor(dialog), JSON.stringify([{ ...anvil(), note: 'Dented' }]));
	return { dialog, save: dialog.getByRole('button', { name: 'Save Changes' }) };
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a save whose answer is lost is looked up, not sent again', async ({ page }) => {
	const answers = tablesInHarper({ shop: { products: productsTable([anvil()]) } });
	const operations = await connectToCluster(page, answers);
	await loseAnswerTo(page, operations, 'update', answers.update);
	const { dialog, save } = await dentAnvil(page);
	await save.click();

	await expect(toast(page, 'Record updated successfully')).toContainText('Studio read the stored record back');
	await expect(dialog).toBeHidden();
	await expect(cell(page, 'Dented')).toBeVisible();
	expect(sent(operations, 'update')).toEqual([dent]);
});

test('a save that stored nothing says so, and the edit stays in the editor to be saved again', async ({ page }) => {
	const products = productsTable([anvil()]);
	const answers = tablesInHarper({ shop: { products } });
	const tooBusy = new Refusal(503, 'Outstanding write transactions have too long a queue, please try again later');
	let busy = false;
	const operations = await connectToCluster(page, {
		...answers,
		update: (operation: Operation) => busy ? tooBusy : answers.update(operation),
	});
	const { dialog, save } = await dentAnvil(page);
	// Someone else has deleted the record, and puts it back before the second try.
	products.rows = [];
	await save.click();
	await expect(toast(page, "The record wasn't updated")).toContainText('nothing is stored under its primary key');

	products.rows = [anvil()];
	busy = true;
	await save.click();
	await expect(toast(page, 'Outcome unknown')).toContainText("the stored records don't show it yet");

	busy = false;
	await save.click();
	await expect(toast(page, 'Record updated successfully')).toBeVisible();
	await expect(dialog).toBeHidden();
	expect(sent(operations, 'update')).toEqual([dent, dent, dent]);
});

test('a new record whose answer is lost is sent once, and shows up in the table to check', async ({ page }) => {
	const products = productsTable([anvil()]);
	const operations = await connectToCluster(page, tablesInHarper({ shop: { products } }));
	await loseAnswerTo(page, operations, 'insert', ({ records }) => {
		products.rows.push({ id: '0b9a3c52-6f1e-4c7a-9d25-1e8f7a6b4c3d', ...(records as object[])[0] });
	});
	await page.goto(productsPath);
	await page.getByRole('button', { name: 'Add New Record(s)' }).click();
	const dialog = page.getByRole('dialog', { name: 'Add New products' });
	await expect(monacoEditor(dialog)).toBeVisible(chunkLoads);
	await replaceEditorText(monacoEditor(dialog), '{ "name": "Dowel", "stock": 1 }');
	await dialog.getByRole('button', { name: 'Save Changes' }).click();

	await expect(toast(page, 'Outcome unknown')).toContainText('or it may happen twice');
	await expect(monacoEditor(dialog)).toContainText('Dowel');
	expect(sent(operations, 'insert')).toEqual([
		{ operation: 'insert', database: 'shop', table: 'products', records: [{ name: 'Dowel', stock: 1 }] },
	]);
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(cell(page, 'Dowel')).toBeVisible();
});
