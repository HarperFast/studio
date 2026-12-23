import { expect, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { productsTable, tablesInHarper, threePagesOfProducts } from './mockTables';

test.use({ viewport: { width: 900, height: 640 } });

test('in a narrow window the sections are in a menu, and a notice leaves the pager within reach', async ({ page }) => {
	await mockSignedInStudio(page);
	await page.route(
		'**/SystemStatus/',
		route => route.fulfill({ json: [{ id: 'sta-maintenance', type: 'maintenance', message: 'Maintenance tonight' }] }),
	);
	await connectToCluster(page, tablesInHarper({ shop: { products: productsTable(threePagesOfProducts()) } }));
	await page.goto(`${clusterPath}/databases/shop/products`);
	await expect(page.getByRole('region', { name: 'System notifications' })).toContainText('Maintenance tonight');
	await page.getByRole('button', { name: 'Next page' }).click();
	await expect(page.getByRole('cell', { name: 'prod-21', exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

	const sections = page.getByRole('navigation', { name: 'Studio sections' });
	await sections.getByRole('button', { name: 'Studio sections · Databases' }).click();
	await page.getByRole('menuitem', { name: 'Config', exact: true }).click();
	await expect(sections.getByRole('button', { name: 'Studio sections · Config' })).toBeVisible();
	await expect(page).toHaveURL(/\/config/);
});
