import { expect, type Page, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { productsTable, tablesInHarper, threePagesOfProducts } from './mockTables';

const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a filter set on a later page starts at its first match, and pages through the matches alone', async ({ page }) => {
	const rows = threePagesOfProducts().map((row, index) => ({
		...row,
		name: `${index < 25 ? 'Rex' : 'Ada'} ${index + 1}`,
	}));
	await connectToCluster(page, tablesInHarper({ shop: { products: productsTable(rows) } }));
	await page.goto(`${clusterPath}/databases/shop/products`);
	await page.getByRole('button', { name: 'Next page' }).click();
	await expect(cell(page, 'prod-40')).toBeVisible();

	await page.getByRole('button', { name: 'Show Filters' }).click();
	await page.getByRole('textbox', { name: 'Filter name' }).fill('Rex*');
	await page.getByRole('textbox', { name: 'Filter name' }).press('Enter');
	await expect(page.getByText('More than 20 matching records')).toBeVisible();
	await expect(cell(page, 'prod-01')).toBeVisible();

	await page.getByRole('button', { name: 'Next page' }).click();
	await expect(page.getByText('25 matching records', { exact: true })).toBeVisible();
	await expect(cell(page, 'prod-25')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
});
