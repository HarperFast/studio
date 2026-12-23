import { expect, type Page, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation, Refusal } from './mockStudio';
import { monacoEditor, replaceEditorText } from './monaco';

type Role = { id: string; role: string; permission: Record<string, unknown>; __updatedtime__: number };

const role = (id: string, permission: Role['permission']): Role => ({ id, role: id, permission, __updatedtime__: 1 });
const table = (allowed: object = {}) => ({
	read: false,
	insert: false,
	update: false,
	delete: false,
	attribute_permissions: [],
	...allowed,
});

/** `support` reads one table; `admin` is signed in as `super_user`. */
const superUser = role('super_user', { super_user: true });
const support = () => role('support', { super_user: false, shop: { tables: { products: table({ read: true }) } } });

/** Harper's role operations over `stored`, on a cluster with the tables `shop.products` and `shop.orders`. */
function roleStore(stored: Role[]) {
	const describe = (name: string) => ({
		schema: 'shop',
		name,
		primary_key: 'id',
		attributes: [{ attribute: 'id', type: 'ID', is_primary_key: true }, { attribute: 'name', type: 'String' }],
	});
	const find = (id: unknown) => stored.find((one) => one.id === id)!;
	return {
		user_info: { username: 'admin', active: true, role: superUser },
		describe_all: { shop: { products: describe('products'), orders: describe('orders') } },
		list_roles: () => stored,
		add_role: ({ role: name, permission }: Operation) => {
			stored.push(role(String(name), permission as Role['permission']));
			return stored.at(-1)!;
		},
		alter_role: ({ id, permission }: Operation) =>
			Object.assign(find(id), { permission, __updatedtime__: find(id).__updatedtime__ + 1 }),
		drop_role: ({ id }: Operation): unknown => {
			stored.splice(stored.indexOf(find(id)), 1);
			return { message: `${id} successfully deleted` };
		},
	};
}

const rolesPath = `${clusterPath}/config/roles`;
const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });
const writes = (operations: Operation[]) => operations.filter(({ operation }) => /^(add|alter|drop)_/.test(operation));

async function openRole(page: Page, id: string) {
	await page.goto(rolesPath);
	await page.getByRole('cell', { name: id, exact: true }).first().click();
	return page.getByRole('dialog', { name: `Role "${id}"` });
}

async function startNewRole(page: Page, name: string) {
	await page.goto(rolesPath);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Add New Role' });
	await dialog.getByLabel('Name').fill(name);
	return dialog;
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a new role gets the access that was ticked, and no more', async ({ page }) => {
	const operations = await connectToCluster(page, roleStore([superUser]));
	const dialog = await startNewRole(page, 'support');
	await dialog.getByRole('checkbox', { name: 'Read on shop.products' }).click();
	await dialog.getByRole('button', { name: 'Add Role' }).click();
	await expect(row(page, 'support')).toBeVisible();
	await expect(dialog).toBeHidden();
	expect(writes(operations)).toEqual([{
		operation: 'add_role',
		role: 'support',
		permission: { super_user: false, structure_user: false, shop: { tables: { products: table({ read: true }) } } },
	}]);
});

test('a super user role is sent as that alone, which is all Harper accepts', async ({ page }) => {
	const operations = await connectToCluster(page, roleStore([superUser]));
	const dialog = await startNewRole(page, 'owner');
	await dialog.getByRole('checkbox', { name: 'Read on shop.products' }).click();
	await dialog.getByRole('radio', { name: /^Super user/ }).click();
	await dialog.getByRole('button', { name: 'Add Role' }).click();
	await expect(row(page, 'owner')).toContainText('Yes');
	expect(writes(operations)).toEqual([{ operation: 'add_role', role: 'owner', permission: { super_user: true } }]);
});

test('adding a permission keeps the rest of the role', async ({ page }) => {
	const operations = await connectToCluster(page, roleStore([superUser, support()]));
	const dialog = await openRole(page, 'support');
	await dialog.getByRole('checkbox', { name: 'Insert on shop.orders' }).click();
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	await expect(dialog).toBeHidden();
	expect(writes(operations)).toEqual([{
		operation: 'alter_role',
		id: 'support',
		permission: {
			super_user: false,
			shop: { tables: { products: table({ read: true }), orders: table({ insert: true }) } },
		},
	}]);
});

test('limiting a role to some operations sends that list', async ({ page }) => {
	const operations = await connectToCluster(page, roleStore([superUser, support()]));
	const dialog = await openRole(page, 'support');
	await dialog.getByRole('switch', { name: 'Restrict operations' }).click();
	await expect(dialog.getByText('this role cannot run any Operations API call')).toBeVisible();
	await dialog.getByRole('checkbox', { name: /^read_only/ }).click();
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	await expect(dialog).toBeHidden();
	const [{ permission }] = writes(operations);
	expect(permission).toEqual({ ...support().permission, operations: ['read_only'] });
});

test('a role written as JSON is saved as written, once it parses', async ({ page }) => {
	const operations = await connectToCluster(page, roleStore([superUser, support()]));
	const dialog = await openRole(page, 'support');
	await dialog.getByRole('button', { name: 'Edit as JSON' }).click();
	const save = dialog.getByRole('button', { name: 'Save Changes' });
	await replaceEditorText(monacoEditor(dialog), '{ "super_user": false, ');
	await expect(save).toBeDisabled();
	const permission = { super_user: false, shop: { tables: { orders: table({ delete: true }) } } };
	await replaceEditorText(monacoEditor(dialog), JSON.stringify(permission));
	await save.click();
	await expect(dialog).toBeHidden();
	expect(writes(operations)).toEqual([{ operation: 'alter_role', id: 'support', permission }]);
});

test('your own role opens to read, not to change', async ({ page }) => {
	await connectToCluster(page, roleStore([superUser, support()]));
	const own = await openRole(page, 'super_user');
	await expect(own).toHaveAccessibleName('View Role "super_user"');
	await expect(own.getByRole('radio', { name: 'Standard' })).toBeDisabled();
	await expect(own.getByRole('button', { name: 'Save Changes' })).toHaveCount(0);
	await expect(own.getByRole('button', { name: 'Delete Role' })).toHaveCount(0);
});

test("another admin's change is not overwritten without asking", async ({ page }) => {
	const stored = [superUser, support()];
	await page.clock.install();
	const operations = await connectToCluster(page, roleStore(stored));
	const dialog = await openRole(page, 'support');
	await dialog.getByRole('checkbox', { name: 'Insert on shop.orders' }).click();
	const theirs = { super_user: false, shop: { tables: { products: table({ read: true, update: true }) } } };
	stored[1] = { ...stored[1], permission: theirs, __updatedtime__: 2 };
	await page.clock.fastForward('00:10');
	await expect(dialog.getByText('This role was changed somewhere else')).toBeVisible();
	const save = dialog.getByRole('button', { name: 'Save Changes' });
	await expect(save).toBeDisabled();

	await dialog.getByRole('button', { name: 'Load the latest version' }).click();
	await expect(dialog.getByRole('checkbox', { name: 'Update on shop.products' })).toBeChecked();
	await expect(dialog.getByRole('checkbox', { name: 'Insert on shop.orders' })).not.toBeChecked();
	await expect(save).toBeEnabled();
	expect(writes(operations)).toEqual([]);
});

test('a role still in use is not dropped, and says so', async ({ page }) => {
	const refusal = 'Cannot drop role support as it has active user(s) tied to this role';
	const operations = await connectToCluster(page, {
		...roleStore([superUser, support()]),
		drop_role: new Refusal(409, refusal),
	});
	const dialog = await openRole(page, 'support');
	await dialog.getByRole('button', { name: 'Delete Role' }).click();
	const confirm = page.getByRole('dialog', { name: 'Are you sure you want to delete this role?' });
	await expect(confirm).toBeVisible();
	expect(writes(operations)).toEqual([]);
	await confirm.getByRole('button', { name: 'Delete' }).click();
	await expect(page.locator('[data-sonner-toast]')).toContainText(refusal);
	expect(writes(operations)).toEqual([{ operation: 'drop_role', id: 'support' }]);
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeVisible();
});
