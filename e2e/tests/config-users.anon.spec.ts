import { expect, type Locator, type Page, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio, type Operation, Refusal } from './mockStudio';

const role = (id: string, permission: object) => ({ id, role: id, permission });
const superUser = role('super_user', { super_user: true });
const support = role('support', { super_user: false });

function user(username: string, userRole = support, active = true) {
	return { username, active, role: userRole, __createdtime__: Date.now(), __updatedtime__: Date.now() };
}

/** Harper's user operations over `stored`, with a super user and a support role to pick from. */
function userStore(stored: ReturnType<typeof user>[]) {
	const roles = [superUser, support];
	const find = (username: unknown) => stored.find((one) => one.username === username)!;
	return {
		list_roles: roles,
		list_users: () => stored,
		add_user: ({ username, role: roleId }: Operation) => {
			if (find(username)) {
				return new Refusal(409, `User ${username} already exists`);
			}
			stored.push(user(String(username), roles.find(({ id }) => id === roleId)));
			return { message: `${username} successfully added` };
		},
		alter_user: ({ username, role: roleId, active = find(username).active }: Operation) => {
			Object.assign(find(username), { role: roles.find(({ id }) => id === roleId), active });
			return { message: 'updated 1 of 1 records', update_hashes: [username], skipped_hashes: [] };
		},
		drop_user: ({ username }: Operation) => {
			stored.splice(stored.indexOf(find(username)), 1);
			return { message: `${username} successfully deleted` };
		},
	};
}

const usersPath = `${clusterPath}/config/users`;
const row = (page: Page, username: string) => page.getByRole('row').filter({ hasText: username });
const writes = (operations: Operation[]) => operations.filter(({ operation }) => /^(add|alter|drop)_/.test(operation));

async function pickRole(page: Page, dialog: Locator, name: string) {
	await dialog.getByRole('combobox').click();
	await page.getByRole('option', { name }).click();
}

async function openUser(page: Page, username: string) {
	await page.goto(usersPath);
	await page.getByRole('cell', { name: username, exact: true }).click();
	return page.getByRole('dialog', { name: 'Edit User' });
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a name that is taken keeps the form, to be corrected and sent again', async ({ page }) => {
	const operations = await connectToCluster(page, userStore([user('admin', superUser), user('casey')]));
	await page.goto(usersPath);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Add New User' });
	await dialog.getByLabel('Username').fill('casey');
	await dialog.getByLabel('Password', { exact: true }).fill('fixture-password');
	await dialog.getByLabel('Confirm Password').fill('fixture-password');
	await pickRole(page, dialog, 'support');
	await dialog.getByRole('button', { name: 'Add User' }).click();
	await expect(page.locator('[data-sonner-toast]')).toContainText('User casey already exists');

	await dialog.getByLabel('Username').fill('morgan');
	await dialog.getByRole('button', { name: 'Add User' }).click();
	await expect(row(page, 'morgan')).toContainText('support');
	await expect(dialog).toBeHidden();
	const added = { operation: 'add_user', active: true, password: 'fixture-password', role: 'support' };
	expect(writes(operations)).toEqual(
		['casey', 'morgan'].map((username) => expect.objectContaining({ ...added, username })),
	);
});

test('passwords that differ are not sent', async ({ page }) => {
	const operations = await connectToCluster(page, userStore([user('admin', superUser)]));
	await page.goto(usersPath);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Add New User' });
	await dialog.getByLabel('Username').fill('casey');
	await dialog.getByLabel('Password', { exact: true }).fill('fixture-password');
	await dialog.getByLabel('Confirm Password').fill('fixture-passwrod');
	await pickRole(page, dialog, 'support');
	await dialog.getByRole('button', { name: 'Add User' }).click();
	await expect(dialog.getByText('Passwords do not match.')).toBeVisible();
	expect(writes(operations)).toEqual([]);
});

test('a new password is sent, and the role stays', async ({ page }) => {
	const operations = await connectToCluster(page, userStore([user('admin', superUser), user('casey')]));
	const dialog = await openUser(page, 'casey');
	await dialog.getByLabel('Change Password').fill('another-fixture-password');
	await dialog.getByLabel('Confirm Password').fill('another-fixture-password');
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	await expect(page.locator('[data-sonner-toast]')).toContainText('User edited successfully!');
	expect(writes(operations)).toEqual([
		{ operation: 'alter_user', username: 'casey', role: 'support', password: 'another-fixture-password' },
	]);
});

test('changing a role leaves the password and the active flag alone', async ({ page }) => {
	const operations = await connectToCluster(page, userStore([user('admin', superUser), user('casey')]));
	const dialog = await openUser(page, 'casey');
	await pickRole(page, dialog, 'super_user');
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	await expect(row(page, 'casey')).toContainText('super_user');
	expect(writes(operations)).toEqual([{ operation: 'alter_user', username: 'casey', role: 'super_user' }]);
});

test('turning a user off keeps their role and password', async ({ page }) => {
	const operations = await connectToCluster(page, userStore([user('admin', superUser), user('casey')]));
	const dialog = await openUser(page, 'casey');
	await dialog.getByRole('switch', { name: 'Active' }).click();
	await dialog.getByRole('button', { name: 'Save Changes' }).click();
	await expect(row(page, 'casey')).toContainText('false');
	expect(writes(operations)).toEqual([{ operation: 'alter_user', username: 'casey', role: 'support', active: false }]);
});

test('you can neither turn off nor delete the account you are signed in with', async ({ page }) => {
	await connectToCluster(page, userStore([user('admin', superUser), user('root', superUser)]));
	const own = await openUser(page, 'admin');
	await expect(own.getByLabel('Change Password')).toBeVisible();
	await expect(own.getByRole('switch', { name: 'Active' })).toHaveCount(0);
	await expect(own.getByRole('button', { name: 'Delete this user' })).toHaveCount(0);

	const other = await openUser(page, 'root');
	await expect(other.getByRole('switch', { name: 'Active' })).toBeEnabled();
	await expect(other.getByRole('button', { name: 'Delete this user' })).toBeVisible();
});

test('the only active super user cannot be given a lesser role', async ({ page }) => {
	await connectToCluster(page, userStore([user('admin', superUser), user('root', superUser, false), user('casey')]));
	const dialog = await openUser(page, 'admin');
	const save = dialog.getByRole('button', { name: 'Save Changes' });
	await expect(save).toBeEnabled();
	await pickRole(page, dialog, 'support');
	await expect(dialog.getByText('This is the only active super user')).toBeVisible();
	await expect(save).toBeDisabled();
});

test('deleting a user waits for their name to be typed', async ({ page }) => {
	const operations = await connectToCluster(
		page,
		userStore([user('admin', superUser), user('casey'), user('morgan')]),
	);
	const dialog = await openUser(page, 'casey');
	await dialog.getByRole('button', { name: 'Delete this user' }).click();
	const confirm = dialog.getByRole('button', { name: 'Delete User', exact: true });
	await dialog.getByLabel('Confirm Username').fill('morgan');
	await expect(confirm).toBeDisabled();
	await dialog.getByLabel('Confirm Username').fill('casey');
	await confirm.click();
	await expect(row(page, 'casey')).toHaveCount(0);
	await expect(row(page, 'morgan')).toBeVisible();
	expect(writes(operations)).toEqual([{ operation: 'drop_user', username: 'casey' }]);
});

test('the filter finds users by name or by role', async ({ page }) => {
	await connectToCluster(page, userStore([user('admin', superUser), user('casey'), user('morgan')]));
	await page.goto(usersPath);
	const filter = page.getByRole('searchbox', { name: 'Filter users' });
	await filter.fill('morg');
	await expect(row(page, 'casey')).toHaveCount(0);
	await expect(row(page, 'morgan')).toBeVisible();
	await filter.fill('support');
	await expect(row(page, 'casey')).toBeVisible();
	await expect(row(page, 'morgan')).toBeVisible();
	await expect(row(page, 'admin')).toHaveCount(0);
});
