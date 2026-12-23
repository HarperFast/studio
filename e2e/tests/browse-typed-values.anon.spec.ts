import { expect, type Page, test } from '@playwright/test';
import { mockClusterHosts } from './mockClusterHosts';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation } from './mockStudio';
import { productsTable, tablesInHarper } from './mockTables';
import { chunkLoads, monacoEditor, replaceEditorText } from './monaco';

const sent = (operations: Operation[], name: string) => operations.filter(({ operation }) => operation === name);

async function openRecord(page: Page, text: string) {
	await page.getByRole('cell', { name: text, exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Edit Record' });
	const editor = monacoEditor(dialog);
	await expect(editor).toContainText(`"${text}"`, chunkLoads);
	return { dialog, editor, save: dialog.getByRole('button', { name: 'Save Changes' }) };
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('editing a record leaves its date, big integer, map and bytes as they were stored', async ({ page }) => {
	const kept = {
		id: 'order-01',
		placedAt: new Date('2026-01-02T03:04:05.678Z'),
		total: 9007199254740993n,
		sizes: new Map([['S', 2], ['M', 5]]),
		photo: Buffer.from('cafe', 'hex'),
	};
	const orders = {
		attributes: [
			{ attribute: 'note', type: 'String' },
			{ attribute: 'placedAt', type: 'Date' },
			{ attribute: 'total', type: 'BigInt' },
			{ attribute: 'sizes', type: 'Any' },
			{ attribute: 'photo', type: 'Bytes' },
		],
		rows: [{ note: 'gift', ...kept }],
	};
	const operations = await connectToCluster(page, tablesInHarper({ shop: { orders } }));
	await page.goto(`${clusterPath}/databases/shop/orders`);
	const opened = await openRecord(page, 'gift');
	await opened.editor.getByText('"gift"').dblclick();
	await page.keyboard.type('card');
	await opened.save.click();
	await expect(opened.dialog).toBeHidden();
	expect(sent(operations, 'update')).toEqual([
		{ operation: 'update', database: 'shop', table: 'orders', records: [{ id: 'order-01', note: 'card' }] },
	]);

	const { dialog, editor, save } = await openRecord(page, 'card');
	await editor.getByText('"card"').click({ clickCount: 3 });
	await page.keyboard.press('Delete');
	await save.click();
	await expect(dialog).toBeHidden();
	expect(sent(operations, 'put')).toEqual([
		{ operation: 'put', database: 'shop', table: 'orders', records: [kept] },
	]);
});

test("on a cluster reached only through Fabric's proxy, an attribute can be cleared but not removed", async ({ page }) => {
	const products = productsTable([{ id: 'prod-01', name: 'Anvil', stock: 3, note: 'Heavy' }]);
	const server = await mockClusterHosts(page, { reachable: false, answers: tablesInHarper({ shop: { products } }) });
	await page.goto(`${clusterPath}/databases/shop/products`);
	const { dialog, editor, save } = await openRecord(page, 'Heavy');
	await replaceEditorText(editor, '[{ "id": "prod-01", "name": "Anvil", "stock": 3 }]');
	await save.click();
	await expect(page.getByText("Attributes can't be removed over this connection")).toBeVisible();
	expect(server.sentFor('put', 'update')).toEqual([]);

	await replaceEditorText(editor, '[{ "id": "prod-01", "name": "Anvil", "stock": 3, "note": null }]');
	await save.click();
	await expect(dialog).toBeHidden();
	expect(server.sentFor('put', 'update')).toEqual([{
		to: 'proxy',
		operation: { operation: 'update', database: 'shop', table: 'products', records: [{ id: 'prod-01', note: null }] },
	}]);
});
