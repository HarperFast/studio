import { expect, type Page, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation } from './mockStudio';
import { type Row, tablesInHarper } from './mockTables';

const shopDatabase = (tables: Record<string, Row[]>) =>
	tablesInHarper({
		shop: Object.fromEntries(
			Object.entries(tables).map(([name, rows]) => [
				name,
				{ attributes: [{ attribute: 'name', type: 'String' }], rows },
			]),
		),
	});

/** The job that a CSV import starts, as far as `load` says it has come. */
function csvJob(load: { status: string; message?: string }) {
	const job = { id: 'job-fixture', type: 'csv_data_load', user: 'admin' };
	return {
		csv_data_load: { message: `Starting job with id ${job.id}`, job_id: job.id },
		get_job: ({ id }: Operation) => id === job.id ? [{ ...job, ...load }] : [],
	};
}

const shopPath = `${clusterPath}/databases/shop`;
const tree = (page: Page) => page.getByRole('tree', { name: 'Databases tree' });
const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });
const writes = (operations: Operation[]) =>
	operations.filter(({ operation }) => /^(create|drop|insert|csv)/.test(operation));

async function openImport(page: Page, table: string, file: { name: string; mimeType: string; text: string }) {
	await page.goto(`${shopPath}/${table}`);
	await page.getByRole('button', { name: 'Table options' }).click();
	await page.getByRole('menuitem', { name: 'Import Data' }).click();
	const dialog = page.getByRole('dialog', { name: 'Import Data' });
	const chooser = page.waitForEvent('filechooser');
	await dialog.getByRole('button', { name: 'Click to upload' }).click();
	await (await chooser).setFiles({ name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.text) });
	return dialog;
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a new table opens once Harper has created it', async ({ page }) => {
	const operations = await connectToCluster(page, shopDatabase({ products: [] }));
	await page.goto(shopPath);
	await page.getByRole('main').getByRole('button', { name: 'Create a Table' }).last().click();
	const dialog = page.getByRole('dialog', { name: 'Create a New Table' });
	await dialog.getByLabel('Table Name').fill('returns');
	await dialog.getByLabel('Primary Key').fill('id');
	await dialog.getByRole('button', { name: 'Create New Table' }).click();
	await expect(page).toHaveURL(/databases\/shop\/returns$/);
	await expect(tree(page).getByRole('button', { name: 'returns' })).toBeVisible();
	expect(writes(operations)).toEqual([
		{ operation: 'create_table', database: 'shop', table: 'returns', primary_key: 'id', replicated: true },
	]);
});

test('dropping a table asks first, and leaves the others', async ({ page }) => {
	const operations = await connectToCluster(page, shopDatabase({ products: [], returns: [] }));
	await page.goto(`${shopPath}/returns`);
	await page.getByRole('button', { name: 'Table options' }).click();
	await page.getByRole('menuitem', { name: 'Drop Table' }).click();
	const confirm = page.getByRole('dialog', { name: 'Are you sure you want to drop this table?' });
	await expect(confirm).toContainText('shop > returns');
	expect(writes(operations)).toEqual([]);
	await confirm.getByRole('button', { name: 'Drop', exact: true }).click();
	await expect(tree(page).getByRole('button', { name: 'products' })).toBeVisible();
	await expect(tree(page).getByRole('button', { name: 'returns' })).toHaveCount(0);
	expect(writes(operations)).toEqual([{
		operation: 'drop_table',
		database: 'shop',
		table: 'returns',
		replicated: true,
	}]);
});

test('a CSV import follows its job, then shows what was loaded', async ({ page }) => {
	const text = 'id,name\n1,Anvil\n2,Bellows\n';
	const products: Row[] = [];
	const load = { status: 'IN_PROGRESS' };
	const operations = await connectToCluster(page, { ...shopDatabase({ products }), ...csvJob(load) });
	const dialog = await openImport(page, 'products', { name: 'products.csv', mimeType: 'text/csv', text });
	await dialog.getByRole('button', { name: 'Import Data' }).click();
	await expect(page.getByText(/^Running .* job-fixture$/)).toBeVisible();
	products.push({ id: '1', name: 'Anvil' }, { id: '2', name: 'Bellows' });
	Object.assign(load, { status: 'COMPLETE', message: 'successfully loaded 2 of 2 records' });
	await expect(page.getByText('successfully loaded 2 of 2 records')).toBeVisible();
	await expect(cell(page, 'Bellows')).toBeVisible();
	expect(writes(operations)).toEqual([
		{ operation: 'csv_data_load', database: 'shop', table: 'products', action: 'insert', data: text },
	]);
});

test('a failed import says why', async ({ page }) => {
	await connectToCluster(page, {
		...shopDatabase({ products: [] }),
		...csvJob({ status: 'ERROR', message: "Invalid attribute name: ''" }),
	});
	const dialog = await openImport(page, 'products', { name: 'bad.csv', mimeType: 'text/csv', text: 'id,\n1,Anvil\n' });
	await dialog.getByRole('button', { name: 'Import Data' }).click();
	await expect(page.getByText('Invalid attribute name')).toBeVisible();
	await expect(dialog).toBeVisible();
});

test('a JSON file for a table that does not exist creates it first', async ({ page }) => {
	const records = [{ id: 'r-1', name: 'Anvil' }];
	const operations = await connectToCluster(page, shopDatabase({ products: [] }));
	const dialog = await openImport(page, 'products', {
		name: 'returns.json',
		mimeType: 'application/json',
		text: JSON.stringify(records),
	});
	await dialog.getByRole('textbox', { name: 'Table' }).fill('returns');
	await dialog.getByRole('button', { name: 'Import Data' }).click();
	await expect(page).toHaveURL(/databases\/shop\/returns$/);
	await expect(cell(page, 'Anvil')).toBeVisible();
	expect(writes(operations)).toEqual([
		{ operation: 'create_table', database: 'shop', table: 'returns', primary_key: 'id', replicated: true },
		{ operation: 'insert', database: 'shop', table: 'returns', records },
	]);
});

test('a CSV export holds every property a record carries, declared or not', async ({ page }) => {
	await connectToCluster(
		page,
		shopDatabase({ products: [{ id: '1', name: 'Anvil, heavy' }, { id: '2', name: 'Bellows', color: 'red' }] }),
	);
	await page.goto(`${shopPath}/products`);
	await page.getByRole('button', { name: 'Table options' }).click();
	const download = page.waitForEvent('download');
	await page.getByRole('menuitem', { name: 'Export CSV' }).click();
	const file = await download;
	expect(file.suggestedFilename()).toMatch(/^shop\.products\..+\.csv$/);
	expect(await readFile(await file.path(), 'utf8')).toBe(
		'"id","name","color"\n"1","Anvil, heavy",\n"2","Bellows","red"\n',
	);
});

test('someone who may only read is offered no way to write', async ({ page }) => {
	const read = { read: true, insert: false, update: false, delete: false, attribute_permissions: [] };
	const role = {
		id: 'support',
		role: 'support',
		permission: { super_user: false, shop: { tables: { products: read } } },
	};
	await connectToCluster(page, {
		...shopDatabase({ products: [{ id: '1', name: 'Anvil' }] }),
		user_info: { username: 'casey', active: true, role },
	});
	await page.goto(`${shopPath}/products`);
	await expect(cell(page, 'Anvil')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add New Record(s)' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Create a Table' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Table options' }).click();
	const menu = page.getByRole('menu', { name: 'Table options' });
	await expect(menu.getByRole('menuitem', { name: 'Export CSV' })).toBeVisible();
	await expect(menu.getByRole('menuitem', { name: /Import|Drop/ })).toHaveCount(0);
});
