import { expect, type Page, test } from '@playwright/test';
import { account, type Answers, member, mockAccount, refusal } from './mockCentralManager';
import { organization } from './mockStudio';

const person = (name: string, changes: object = {}) => ({
	id: `usr-${name}`,
	email: `${name}@example.test`,
	firstname: 'Morgan',
	lastname: 'Lake',
	status: 'ACTIVE',
	isVerified: true,
	...changes,
});
const invited = (name: string) => person(name, { firstname: '', lastname: '', status: 'PENDING', isVerified: false });
const role = (roleName: string, ...users: Array<ReturnType<typeof person>>) => ({
	id: `rol-${roleName}`,
	roleName,
	organizationId: organization.id,
	users,
});

/** Central manager's members: you, the admin; `morgan`, with two roles; and `pending`, who is still invited. */
function membership(): Answers {
	const morgan = person('morgan');
	const roles = [
		role('admin', person('fixture', { email: account.email })),
		role('developer', morgan, invited('pending')),
		role('support', morgan),
	];
	const find = (id: unknown) => roles.find(one => one.id === id)!;
	const unlink = (one: typeof roles[number], userId: string) => {
		one.users = one.users.filter(({ id }) => id !== userId);
	};
	return {
		[`GET /OrganizationRole/${organization.id}`]: () => ({
			json: roles.map(one => ({ ...one, userIds: one.users.map(({ id }) => id) })),
		}),
		'POST /OrganizationRole/': ({ email, roleId }) => {
			const known = roles.flatMap(({ users }) => users).find(one => one.email === email && one.status === 'ACTIVE');
			if (!known) {
				return refusal(404, 'User not found');
			}
			find(roleId).users.push(known);
			return { json: { id: roleId, role: find(roleId).roleName } };
		},
		...Object.fromEntries(roles.flatMap(one =>
			one.users.map(({ id }) => [
				`DELETE /OrganizationRole/role/${one.id}/user/${id}`,
				() => {
					unlink(one, id);
					return { json: { roleId: one.id, userId: id, deleted: true } };
				},
			])
		)),
		'POST /UserInvite/': ({ email, roleId }) => {
			const invitation = invited(String(email).split('@')[0]);
			unlink(find(roleId), invitation.id);
			find(roleId).users.push(invitation);
			return { json: { id: invitation.id, email, roleId } };
		},
		'DELETE /UserInvite/usr-pending': () => {
			roles.forEach(one => unlink(one, 'usr-pending'));
			return {
				json: { id: 'usr-pending', roleId: 'rol-developer', organizationId: organization.id, deleted: true },
			};
		},
	};
}

const usersPath = `/#/${organization.id}/users`;
const row = (page: Page, email: string) => page.getByRole('row').filter({ hasText: email });
const toast = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text });

async function openMember(page: Page, email: string) {
	await page.getByRole('cell', { name: email }).click();
	return page.getByRole('dialog', { name: email });
}

test('inviting someone new asks first, then sends the email and role already chosen', async ({ page }) => {
	const writes = await mockAccount(page, membership());
	await page.goto(usersPath);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Email').fill('casey@example.test');
	await dialog.getByRole('combobox').click();
	await page.getByRole('option', { name: /^developer/ }).click();
	await dialog.getByRole('button', { name: 'Add User' }).click();
	await expect(dialog).toHaveAccessibleName('Invite User');
	const body = { email: 'casey@example.test', roleId: 'rol-developer' };
	expect(writes).toEqual([{ request: 'POST /OrganizationRole/', body }]);
	await dialog.getByRole('button', { name: 'Invite User' }).click();
	await expect(row(page, 'casey@example.test')).toContainText('PENDING');
	expect(writes.slice(1)).toEqual([{ request: 'POST /UserInvite/', body }]);
});

test('an invitation can be sent again, and calling it off deletes the invitation itself', async ({ page }) => {
	const writes = await mockAccount(page, membership());
	await page.goto(usersPath);
	await row(page, 'pending@example.test').getByRole('button', { name: 'Resend invite' }).click();
	await expect(toast(page, 'Invitation resent to pending@example.test.')).toBeVisible();
	const dialog = await openMember(page, 'pending@example.test');
	await dialog.getByRole('button', { name: 'Cancel invite' }).click();
	await dialog.getByRole('button', { name: 'Confirm cancellation' }).click();
	await expect(row(page, 'morgan@example.test')).toBeVisible();
	await expect(row(page, 'pending@example.test')).toHaveCount(0);
	expect(writes).toEqual([
		{ request: 'POST /UserInvite/', body: { email: 'pending@example.test', roleId: 'rol-developer' } },
		{ request: 'DELETE /UserInvite/usr-pending', body: null },
	]);
});

test('removing a member takes away every role they have', async ({ page }) => {
	const writes = await mockAccount(page, membership());
	await page.goto(usersPath);
	const dialog = await openMember(page, 'morgan@example.test');
	await dialog.getByRole('button', { name: 'Remove from organization' }).click();
	await expect(dialog.getByRole('alert')).toContainText('This revokes their access');
	expect(writes).toEqual([]);
	await dialog.getByRole('button', { name: 'Confirm removal' }).click();
	await expect(row(page, account.email)).toBeVisible();
	await expect(row(page, 'morgan@example.test')).toHaveCount(0);
	expect(writes.map(({ request }) => request).sort()).toEqual([
		'DELETE /OrganizationRole/role/rol-developer/user/usr-morgan',
		'DELETE /OrganizationRole/role/rol-support/user/usr-morgan',
	]);
});

test('the only admin cannot leave until someone else has the role', async ({ page }) => {
	const writes = await mockAccount(page, membership());
	await page.goto(usersPath);
	const own = await openMember(page, account.email);
	await expect(own.getByText('You’re the only admin of this organization')).toBeVisible();
	await expect(own.getByRole('checkbox', { name: 'admin' })).toBeDisabled();
	await expect(own.getByRole('button', { name: 'Leave organization' })).toHaveCount(0);
	await own.getByRole('button', { name: 'Close' }).click();
	const dialog = await openMember(page, 'morgan@example.test');
	await dialog.getByRole('checkbox', { name: 'admin' }).click();
	await expect(toast(page, 'Role added successfully')).toBeVisible();
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(row(page, 'morgan@example.test')).toContainText('admin');
	await openMember(page, account.email);
	await expect(own.getByRole('button', { name: 'Leave organization' })).toBeVisible();
	expect(writes).toEqual([
		{ request: 'POST /OrganizationRole/', body: { email: 'morgan@example.test', roleId: 'rol-admin' } },
	]);
});

test('a member who may only look at roles is offered no way to change them', async ({ page }) => {
	await mockAccount(page, {
		...membership(),
		'GET /User/current': () => ({ json: member('viewer', { roles: { view: true } }) }),
	});
	await page.goto(usersPath);
	await expect(row(page, 'pending@example.test')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Resend invite' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
	const dialog = await openMember(page, 'morgan@example.test');
	// Not one of Morgan's own roles: without the right to remove roles, those are disabled anyway.
	await expect(dialog.getByRole('checkbox', { name: 'admin' })).toBeDisabled();
	await expect(dialog.getByRole('button', { name: 'Remove from organization' })).toHaveCount(0);
});
