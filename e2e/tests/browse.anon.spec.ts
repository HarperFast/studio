import { expect, type Page, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation, Refusal } from './mockStudio';
import { monacoEditor, replaceEditorText } from './monaco';

type Product = { id: string; name: string; stock: number; note?: string };

function describeTable(name: string, recordCount = 0) {
	return {
		schema: 'shop',
		name,
		primary_key: 'id',
		audit: true,
		schema_defined: true,
		attributes: [
			{ attribute: 'id', type: 'ID', is_primary_key: true },
			{ attribute: 'name', type: 'String', indexed: true },
			{ attribute: 'stock', type: 'Int' },
			{ attribute: 'note', type: 'String' },
		],
		record_count: recordCount,
	};
}

function productsTable(stored: Product[]) {
	const records = new Map(stored.map((product) => [product.id, product]));
	const describe = () => describeTable('products', records.size);
	const written = (products: unknown) => (products as Product[]).map(({ id }) => id);
	return {
		describe_all: () => ({ shop: { products: describe() } }),
		describe_table: describe,
		search_by_value: ({ sort, offset, limit }: Operation) => {
			const { attribute, descending } = (sort ?? { attribute: 'id' }) as {
				attribute: 'id' | 'name';
				descending?: boolean;
			};
			const rows = [...records.values()].sort((a, b) => a[attribute].localeCompare(b[attribute]));
			return (descending ? rows.reverse() : rows).slice(Number(offset), Number(offset) + Number(limit));
		},
		search_by_id: ({ ids }: Operation) => (ids as string[]).flatMap((id) => records.get(id) ?? []),
		insert: ({ records: added }: Operation) => {
			const skipped = written(added).filter((id) => records.has(id));
			const inserted = (added as Product[]).filter(({ id }) => !records.has(id));
			for (const product of inserted) {
				records.set(product.id, product);
			}
			return {
				message: `inserted ${inserted.length} of ${written(added).length} records`,
				inserted_hashes: written(inserted),
				skipped_hashes: skipped,
			};
		},
		update: ({ records: changed }: Operation) => {
			for (const product of changed as Product[]) {
				records.set(product.id, { ...records.get(product.id), ...product });
			}
			return { message: 'updated 1 of 1 records', update_hashes: written(changed), skipped_hashes: [] };
		},
		put: ({ records: replaced }: Operation) => {
			for (const product of replaced as Product[]) {
				records.set(product.id, product);
			}
			return { message: 'put 1 of 1 records', put_hashes: written(replaced) };
		},
		delete: ({ hash_values }: Operation) => {
			for (const id of hash_values as string[]) {
				records.delete(id);
			}
			return { message: 'records successfully deleted', deleted_hashes: hash_values, skipped_hashes: [] };
		},
	};
}

const anvil = { id: 'prod-01', name: 'Anvil', stock: 3, note: 'Heavy' };
const bellows = { id: 'prod-02', name: 'Bellows', stock: 12 };
const chisel = { id: 'prod-03', name: 'Chisel', stock: 7 };
const drill = { id: 'prod-04', name: 'Drill', stock: 9 };

const productsPath = `${clusterPath}/databases/shop/products`;
const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });
const sent = (operations: Operation[], name: string) => operations.filter(({ operation }) => operation === name);

async function editAnvil(page: Page, text: string) {
	await cell(page, 'Anvil').click();
	const dialog = page.getByRole('dialog', { name: 'Edit Record' });
	const editor = monacoEditor(dialog);
	await expect(editor).toContainText('Heavy');
	await replaceEditorText(editor, text);
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	return dialog;
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('the Databases tab opens a table from the tree and lists its records', async ({ page }) => {
	await connectToCluster(page, productsTable([anvil, bellows]));
	await page.goto(`${clusterPath}/databases`);
	await page.getByRole('treeitem', { name: 'products' }).click();

	await expect(page).toHaveURL(/#\/org-fixture\/clu-fixture\/databases\/shop\/products$/);
	await expect(page.getByRole('row', { name: 'prod-01' })).toContainText('Anvil');
	await expect(page.getByRole('row', { name: 'prod-02' })).toContainText('Bellows');
	await expect(page.getByText('2 records', { exact: true })).toBeVisible();
});

test('saving an edited record sends only what changed', async ({ page }) => {
	const operations = await connectToCluster(page, productsTable([anvil, bellows]));
	await page.goto(productsPath);
	const dialog = await editAnvil(page, '[{ "id": "prod-01", "name": "Anvil", "stock": 4, "note": "Heavy" }]');

	await expect(page.getByText('Record updated successfully')).toBeVisible();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('row', { name: 'prod-01' }).getByRole('cell', { name: '4', exact: true })).toBeVisible();
	expect(sent(operations, 'update')).toEqual([
		{ operation: 'update', database: 'shop', table: 'products', records: [{ id: 'prod-01', stock: 4 }] },
	]);
});

test('removing an attribute replaces the record, since an update would keep it', async ({ page }) => {
	const operations = await connectToCluster(page, productsTable([anvil, bellows]));
	await page.goto(productsPath);
	const dialog = await editAnvil(page, '[{ "id": "prod-01", "name": "Anvil", "stock": 3 }]');

	await expect(dialog).toBeHidden();
	await expect(cell(page, 'Heavy')).toHaveCount(0);
	expect(sent(operations, 'put')).toEqual([{
		operation: 'put',
		database: 'shop',
		table: 'products',
		records: [{ id: 'prod-01', name: 'Anvil', stock: 3 }],
	}]);
	expect(sent(operations, 'update')).toEqual([]);
});

test('an edit that would lose the record is refused and nothing is sent', async ({ page }) => {
	const operations = await connectToCluster(page, productsTable([anvil, bellows]));
	await page.goto(productsPath);
	const dialog = await editAnvil(page, '[{ "id": "prod-01", "name": ');
	await expect(page.getByText("This record isn't valid")).toBeVisible();

	await replaceEditorText(monacoEditor(dialog), '[{ "id": "prod-09", "name": "Anvil", "stock": 3, "note": "Heavy" }]');
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	await expect(page.getByText("This record's id is missing from the save")).toBeVisible();
	await expect(dialog).toBeVisible();
	expect([...sent(operations, 'update'), ...sent(operations, 'put')]).toEqual([]);
});

test('adding records keeps the dialog open to name the ones Harper skipped', async ({ page }) => {
	const operations = await connectToCluster(page, productsTable([anvil]));
	await page.goto(productsPath);
	await page.getByRole('button', { name: 'Add New Record(s)' }).click();
	const dialog = page.getByRole('dialog', { name: 'Add New products' });
	const records = [{ id: 'prod-01', name: 'Copy' }, drill];
	await replaceEditorText(monacoEditor(dialog), JSON.stringify(records));
	await dialog.getByRole('button', { name: 'Save Changes' }).click();

	await expect(dialog.getByRole('alert')).toContainText('prod-01');
	await expect(page.getByText('Added 1 record', { exact: true })).toBeVisible();
	await expect(page.getByText('Skipped 1 record', { exact: true })).toBeVisible();
	expect(sent(operations, 'insert')).toEqual([{ operation: 'insert', database: 'shop', table: 'products', records }]);

	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(cell(page, 'Drill')).toBeVisible();
	await expect(cell(page, 'Anvil')).toBeVisible();
});

test('deleting selected records asks first and deletes only those', async ({ page }) => {
	const operations = await connectToCluster(page, productsTable([anvil, bellows, chisel, drill]));
	await page.goto(productsPath);
	const select = (id: string) => page.getByRole('row', { name: id }).getByRole('checkbox', { name: 'Select record' });
	// The drag goes one row too far and backs off, which must leave that row alone.
	await select('prod-01').hover();
	await page.mouse.down();
	await select('prod-03').hover();
	await select('prod-02').hover();
	await page.mouse.up();
	await select('prod-04').check();
	const remove = page.getByRole('button', { name: 'Delete Selected (3)' });
	await remove.click();
	const confirm = page.getByRole('alertdialog', { name: 'Delete 3 records from "products"?' });
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirm).toBeHidden();
	expect(sent(operations, 'delete')).toEqual([]);

	await remove.click();
	await confirm.getByRole('button', { name: 'Delete' }).click();
	await expect(cell(page, 'Anvil')).toHaveCount(0);
	await expect(cell(page, 'Chisel')).toBeVisible();
	expect(sent(operations, 'delete')).toEqual([
		{ operation: 'delete', database: 'shop', table: 'products', hash_values: ['prod-01', 'prod-02', 'prod-04'] },
	]);
});

test('paging asks Harper for each page of a longer table', async ({ page }) => {
	const products = Array.from({ length: 45 }, (_, index) => ({
		id: `prod-${String(index + 1).padStart(2, '0')}`,
		name: `Product ${index + 1}`,
		stock: index,
	}));
	const operations = await connectToCluster(page, productsTable(products));
	await page.goto(productsPath);
	await expect(cell(page, 'prod-20')).toBeVisible();
	await expect(cell(page, 'prod-21')).toHaveCount(0);

	await page.getByRole('button', { name: 'Next page' }).click();
	await expect(cell(page, 'prod-21')).toBeVisible();
	await expect(cell(page, 'prod-20')).toHaveCount(0);
	await page.getByRole('button', { name: 'Page 3' }).click();
	await expect(cell(page, 'prod-45')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
	const read = { database: 'shop', table: 'products', search_attribute: 'id', search_value: '*', limit: 20 };
	for (const offset of [0, 20, 40]) {
		expect(sent(operations, 'search_by_value')).toContainEqual(expect.objectContaining({ ...read, offset }));
	}
});

test('a second click on a sortable header reverses the order', async ({ page }) => {
	await connectToCluster(
		page,
		productsTable([bellows, anvil, chisel].map((product, index) => ({ ...product, id: `prod-${index}` }))),
	);
	await page.goto(productsPath);
	const firstRow = page.getByRole('row').nth(1);
	await expect(firstRow).toContainText('Bellows');
	const header = page.getByRole('columnheader', { name: 'name' }).getByRole('button', { name: 'name' });
	await header.click();
	await expect(firstRow).toContainText('Anvil');
	await header.click();
	await expect(firstRow).toContainText('Chisel');
});

test('a filter no index can answer asks before scanning the table', async ({ page }) => {
	const operations = await connectToCluster(page, {
		...productsTable([anvil, bellows, chisel]),
		search_by_conditions: [bellows],
	});
	await page.goto(productsPath);
	await page.getByRole('button', { name: 'Show Filters' }).click();
	await page.getByRole('textbox', { name: 'Filter stock' }).fill('>10');
	await page.getByRole('button', { name: 'Apply Filters' }).click();
	const confirm = page.getByRole('alertdialog', { name: 'Scan every record in "products"?' });
	await expect(confirm).toContainText('stock');
	expect(sent(operations, 'search_by_conditions')).toEqual([]);

	await confirm.getByRole('button', { name: 'Scan anyway' }).click();
	await expect(page.getByText('1 matching record', { exact: true })).toBeVisible();
	await expect(cell(page, 'Bellows')).toBeVisible();
	await expect(cell(page, 'Anvil')).toHaveCount(0);
	expect(sent(operations, 'search_by_conditions')[0]).toMatchObject({
		database: 'shop',
		table: 'products',
		conditions: [{ search_attribute: 'stock', search_type: 'greater_than', search_value: 10 }],
		allowFullScan: true,
	});
});

test('a refused read says why', async ({ page }) => {
	await connectToCluster(page, {
		...productsTable([anvil]),
		search_by_value: new Refusal(500, 'Storage is unavailable'),
	});
	await page.goto(productsPath);
	await expect(page.getByText('Storage is unavailable')).toBeVisible();
	await expect(page.getByText('No records')).toHaveCount(0);
});
