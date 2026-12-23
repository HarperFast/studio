import { expect, test } from '@playwright/test';
import { applicationsOnDisk } from './mockApplications';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { tablesInHarper } from './mockTables';
import { chunkLoads } from './monaco';

const schema = `type brands @table(database: "shop") {
	id: ID @primaryKey
	name: String
}

# Sold in the shop
type products @table(database: "shop") @export {
	id: ID @primaryKey
	name: String
	brandId: ID @indexed
}
`;

test.beforeEach(({ page }) => mockSignedInStudio(page));

test("a relationship added in a table's schema is saved into its file, and the table links by it at once", async ({ page }) => {
	const disk = applicationsOnDisk({ 'shop/schema.graphql': schema });
	const nameAttribute = { attribute: 'name', type: 'String' };
	const brands = { attributes: [nameAttribute], rows: [{ id: 'acme', name: 'Acme' }] };
	const products = {
		attributes: [nameAttribute, { attribute: 'brandId', type: 'ID' }],
		rows: [{ id: 'prod-01', name: 'Anvil', brandId: 'acme' }],
	};
	const operations = await connectToCluster(page, {
		...disk.answers,
		...tablesInHarper({ shop: { brands, products } }),
	});
	const header = (name: string) => page.getByRole('columnheader', { name, exact: true });
	const unsaved = page.getByLabel('Unsaved changes');

	await page.goto(`${clusterPath}/databases/shop/products`);
	await expect(header('brandId')).toBeVisible();
	await expect(header('brand')).toHaveCount(0);
	await page.getByRole('button', { name: 'Table options' }).click();
	await page.getByRole('menuitem', { name: 'Edit Schema' }).click();

	await page.getByRole('button', { name: 'products 3 fields' }).click(chunkLoads);
	await page.getByRole('button', { name: 'Add field' }).click();
	await page.getByLabel('Field name').last().fill('brand');
	await page.getByRole('combobox', { name: 'Type' }).last().click();
	await page.getByRole('option', { name: 'brands', exact: true }).click();
	await page.getByRole('button', { name: 'Advanced', exact: true }).last().click();
	await page.getByLabel("Relationship — from (this table's key field)").fill('brandId');
	await expect(unsaved).toBeVisible();
	await page.getByRole('button', { name: /^File/ }).click();
	await page.getByRole('menuitem', { name: /^Save/ }).click();
	await expect(unsaved).toHaveCount(0);

	// The same document, so the table reads what it already knew unless the save told it otherwise.
	await page.goto(`${clusterPath}/databases/shop/products`);
	await expect(page.getByRole('row', { name: /Anvil/ }).getByRole('link', { name: 'acme' })).toBeVisible();
	await expect(header('brand')).toBeVisible();
	expect(operations.filter(({ operation }) => operation === 'set_component_file')).toEqual([{
		operation: 'set_component_file',
		project: 'shop',
		file: 'schema.graphql',
		payload: schema.replace('@indexed\n', '@indexed\n\tbrand: brands @relationship(from: "brandId")\n'),
		replicated: true,
	}]);
});
