import { expect, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { productsTable, tablesInHarper } from './mockTables';

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('dropping a table from its menu in the tree leaves the open table alone', async ({ page }) => {
	const products = productsTable([{ id: 'prod-01', name: 'Anvil' }]);
	const operations = await connectToCluster(page, tablesInHarper({ shop: { hats: productsTable([]), products } }));
	const tree = page.getByRole('tree', { name: 'Databases tree' });
	await page.goto(`${clusterPath}/databases/shop/products`);
	await tree.getByRole('button', { name: 'hats' }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Drop Table' }).click();
	const confirm = page.getByRole('dialog', { name: 'Are you sure you want to drop this table?' });
	await expect(confirm).toContainText('shop > hats');
	await confirm.getByRole('button', { name: 'Drop', exact: true }).click();

	await expect(page.getByText('Table hats dropped successfully')).toBeVisible();
	await expect(tree.getByRole('button', { name: 'products' })).toBeVisible();
	await expect(tree.getByRole('button', { name: 'hats' })).toHaveCount(0);
	expect(operations.filter(({ operation }) => operation === 'drop_table')).toEqual([
		{ operation: 'drop_table', database: 'shop', table: 'hats', replicated: true },
	]);
	await expect(page).toHaveURL(/databases\/shop\/products$/);
	await expect(page.getByRole('cell', { name: 'Anvil', exact: true })).toBeVisible();
});
