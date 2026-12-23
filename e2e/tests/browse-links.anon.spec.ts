import { expect, type Page, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { productsTable, tablesInHarper, threePagesOfProducts } from './mockTables';

const databasesPath = `${clusterPath}/databases`;
const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('opening another table shows it from its first page and unfiltered, whatever the last one was showing', async ({ page }) => {
	const orders = productsTable([{ id: 'order-01', name: 'Ada' }, { id: 'order-02', name: 'Grace' }]);
	const products = productsTable(threePagesOfProducts());
	await connectToCluster(page, tablesInHarper({ shop: { orders, products } }));
	const tree = page.getByRole('tree', { name: 'Databases tree' });
	await page.goto(`${databasesPath}/shop/orders?filters=${encodeURIComponent('{"name":"Grace"}')}`);
	await expect(page.getByText('1 matching record', { exact: true })).toBeVisible();

	await tree.getByRole('button', { name: 'products' }).click();
	await expect(page.getByText('45 records', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Next page' }).click();
	await expect(cell(page, 'prod-21')).toBeVisible();

	await tree.getByRole('button', { name: 'orders' }).click();
	await expect(cell(page, 'Ada')).toBeVisible();
});

test('a link to a table or database that was dropped falls back to one that exists, and Back still works', async ({ page }) => {
	const products = productsTable([{ id: 'prod-01', name: 'Anvil' }]);
	await connectToCluster(page, tablesInHarper({ archive: { products: productsTable([]) }, shop: { products } }));
	await page.goto(`${databasesPath}/warehouse/products`);
	await expect(page).toHaveURL(/databases\/archive$/);
	await expect(page.getByRole('heading', { name: 'archive' })).toBeVisible();

	await page.goto(`${databasesPath}/shop/products`);
	await expect(cell(page, 'Anvil')).toBeVisible();
	await page.goto(`${databasesPath}/shop/returns`);
	await expect(page).toHaveURL(/databases\/shop$/);
	await expect(page.getByRole('heading', { name: 'shop' })).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL(/databases\/shop\/products$/);
	await expect(cell(page, 'Anvil')).toBeVisible();
});

test("a related record's key opens its table filtered to that record, and Back returns", async ({ page }) => {
	const orders = {
		attributes: [{ attribute: 'productId', type: 'ID' }, { attribute: 'product', type: 'Product' }],
		rows: [{ id: 'order-01', productId: 'prod-02' }],
	};
	const products = productsTable([{ id: 'prod-01', name: 'Anvil' }, { id: 'prod-02', name: 'Bellows' }]);
	await connectToCluster(page, tablesInHarper({ shop: { Order: orders, Product: products } }));
	await page.goto(`${databasesPath}/shop/Order`);
	await page.getByRole('link', { name: 'prod-02' }).click();

	await expect(page.getByText('1 matching record', { exact: true })).toBeVisible();
	await expect(cell(page, 'Bellows')).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Filter id' })).toHaveValue('prod-02');

	await page.goBack();
	await expect(page.getByRole('link', { name: 'prod-02' })).toBeVisible();
	await expect(page.getByText('1 record', { exact: true })).toBeVisible();
});
