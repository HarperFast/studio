import { expect, test } from '@playwright/test';
import { account, type Answers, mockAccount } from './mockCentralManager';
import { organization } from './mockStudio';

const accountId = 'sva-0123456789abcdef';
const tokenId = 'oat-0123456789abcdef';
const token = `fot_${tokenId}_made-up-secret`;

/** Central manager's service accounts and their tokens. Only the answer that creates a token holds its secret. */
function serviceAccounts(): Answers {
	const accounts: object[] = [];
	const tokens: object[] = [];
	const created = () => ({ createdAt: new Date().toISOString(), createdByUserId: account.id });
	return {
		[`GET /Organization/${organization.id}`]: () => ({
			json: { ...organization, settings: { oauthConfigs: [], apiTokensEnabled: true } },
		}),
		[`GET /OrganizationRole/${organization.id}`]: () => ({
			json: [{ id: 'rol-deployer', roleName: 'deployer', organizationId: organization.id, userIds: [], users: [] }],
		}),
		[`GET /ServiceAccount/?organizationId=${organization.id}`]: () => ({
			json: accounts.map(one => ({ ...one, activeTokens: tokens.length })),
		}),
		'POST /ServiceAccount/': body => {
			const account = { id: accountId, ...body, roleName: 'deployer', status: 'ACTIVE', activeTokens: 0, ...created() };
			accounts.push(account);
			return { json: account };
		},
		[`GET /ApiToken/?organizationId=${organization.id}&serviceAccountId=${accountId}`]: () => ({
			json: tokens.map(one => ({ ...one, createdByEmail: account.email })),
		}),
		'POST /ApiToken/': ({ serviceAccountId, name, expiresInDays }) => {
			const expiresAt = new Date(Date.now() + Number(expiresInDays) * 86_400_000).toISOString();
			const listed = {
				id: tokenId,
				name,
				serviceAccountId,
				organizationId: organization.id,
				expiresAt,
				lastUsedAt: null,
				...created(),
			};
			tokens.push(listed);
			return { json: { ...listed, token } };
		},
		[`DELETE /ApiToken/${tokenId}`]: () => {
			tokens.length = 0;
			return { json: { id: tokenId, revoked: true } };
		},
	};
}

test("a service account's token is shown once, to copy, and can be revoked", async ({ page }) => {
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	const writes = await mockAccount(page, serviceAccounts());
	await page.goto(`/#/${organization.id}/settings`);
	const dialog = page.getByRole('dialog');
	await page.getByRole('button', { name: 'Create service account' }).click();
	await dialog.getByLabel('Name').fill('github-actions');
	await dialog.getByRole('combobox', { name: 'Role' }).click();
	await page.getByRole('option', { name: /^deployer/ }).click();
	await dialog.getByRole('button', { name: 'Create Service Account' }).click();

	const tokens = page.getByRole('region', { name: 'API tokens of github-actions' });
	await tokens.getByRole('button', { name: 'Create token' }).click();
	await dialog.getByLabel('Name').fill('deploy');
	await dialog.getByRole('button', { name: 'Create Token' }).click();
	await expect(dialog.getByRole('textbox', { name: 'API token' })).toHaveValue(token);
	await dialog.getByRole('button', { name: 'Copy token' }).click();
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(token);
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(tokens.getByRole('row', { name: /^deploy/ })).toContainText('Not used yet');

	await tokens.getByRole('button', { name: 'Create token' }).click();
	await expect(dialog).toHaveAccessibleName('Create API Token');
	await page.keyboard.press('Escape');
	await tokens.getByRole('button', { name: 'Revoke deploy' }).click();
	await dialog.getByRole('button', { name: 'Revoke' }).click();
	await expect(tokens).toContainText('No tokens yet.');
	expect(writes).toEqual([
		{
			request: 'POST /ServiceAccount/',
			body: { organizationId: organization.id, name: 'github-actions', roleId: 'rol-deployer' },
		},
		{ request: 'POST /ApiToken/', body: { serviceAccountId: accountId, name: 'deploy', expiresInDays: 30 } },
		{ request: `DELETE /ApiToken/${tokenId}`, body: null },
	]);
});
