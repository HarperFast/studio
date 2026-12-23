import { expect, type Page, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation, Refusal } from './mockStudio';

type Row = { id: string } & Record<string, unknown>;

/** A `shop` database over `tables`, whose CSV loads run as a job: IN_PROGRESS on the first poll, then `load`'s outcome. */
function shopDatabase(tables: Record<string, Row[]>, load?: { status: string; message: string; rows?: Row[] }) {
	const describe = (name: string) => ({
		schema: 'shop',
		name,
		primary_key: 'id',
		audit: true,
		schema_defined: false,
		attributes: [{ attribute: 'id', is_primary_key: true }, { attribute: 'name' }],
		record_count: tables[name].length,
	});
	const missing = (status: number, table: unknown) => new Refusal(status, `Table 'shop.${table}' does not exist`);
	const job = { id: 'job-fixture', type: 'csv_data_load', user: 'admin' };
	let polls = 0;
	let loadingInto = '';
	return {
		describe_all: () => ({
			shop: Object.fromEntries(Object.keys(tables).map((name) => [name, describe(name)])),
		}),
		describe_table: ({ table }: Operation) => tables[String(table)] ? describe(String(table)) : missing(404, table),
		search_by_value: ({ table }: Operation) => tables[String(table)],
		create_table: ({ table }: Operation) => {
			tables[String(table)] = [];
			return { message: `table 'shop.${table}' successfully created.` };
		},
		drop_table: ({ table }: Operation) => {
			delete tables[String(table)];
			return { message: `successfully deleted table 'shop.${table}'` };
		},
		insert: ({ table, records }: Operation) => {
			if (!tables[String(table)]) {
				return missing(400, table);
			}
			tables[String(table)].push(...records as Row[]);
			const inserted = (records as Row[]).map(({ id }) => id);
			return {
				message: `inserted ${inserted.length} of ${inserted.length} records`,
				inserted_hashes: inserted,
				skipped_hashes: [],
			};
		},
		csv_data_load: ({ table }: Operation) => {
			loadingInto = String(table);
			return { message: `Starting job with id ${job.id}`, job_id: job.id };
		},
		get_job: () => {
			polls++;
			if (polls === 1) {
				return [{ ...job, status: 'IN_PROGRESS' }];
			}
			tables[loadingInto].push(...load?.rows ?? []);
			return [{ ...job, status: load?.status, message: load?.message }];
		},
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
	await expect(tree(page).getByRole('button', { name: 'returns' })).toHaveCount(0);
	await expect(tree(page).getByRole('button', { name: 'products' })).toBeVisible();
	expect(writes(operations)).toEqual([{
		operation: 'drop_table',
		database: 'shop',
		table: 'returns',
		replicated: true,
	}]);
});

test('a CSV import follows its job, then shows what was loaded', async ({ page }) => {
	const text = 'id,name\n1,Anvil\n2,Bellows\n';
	const operations = await connectToCluster(
		page,
		shopDatabase({ products: [] }, {
			status: 'COMPLETE',
			message: 'successfully loaded 2 of 2 records',
			rows: [{ id: '1', name: 'Anvil' }, { id: '2', name: 'Bellows' }],
		}),
	);
	const dialog = await openImport(page, 'products', { name: 'products.csv', mimeType: 'text/csv', text });
	await dialog.getByRole('button', { name: 'Import Data' }).click();
	const toast = page.locator('[data-sonner-toast]');
	await expect(toast).toContainText('Running');
	await expect(toast).toContainText('successfully loaded 2 of 2 records');
	await expect(cell(page, 'Bellows')).toBeVisible();
	expect(writes(operations)).toEqual([
		{ operation: 'csv_data_load', database: 'shop', table: 'products', action: 'insert', data: text },
	]);
});

test('a failed import says why', async ({ page }) => {
	await connectToCluster(
		page,
		shopDatabase({ products: [] }, { status: 'ERROR', message: "Invalid attribute name: ''" }),
	);
	const dialog = await openImport(page, 'products', { name: 'bad.csv', mimeType: 'text/csv', text: 'id,\n1,Anvil\n' });
	await dialog.getByRole('button', { name: 'Import Data' }).click();
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Invalid attribute name' })).toBeVisible();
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
