import { expect, test } from '@playwright/test';
import { account, currentUser, mockAccount } from './mockCentralManager';
import { organization } from './mockStudio';

const okta = {
	id: 'oac-fixture',
	provider: 'okta',
	domain: 'sso.example.test',
	clientId: '****',
	clientSecret: '****',
	scope: 'openid email profile',
	enabled: true,
	required: false,
};

test('only an admin who signed in through Okta can make it required, so nobody locks themselves out', async ({ page }) => {
	let user: object = account;
	await mockAccount(page, {
		'GET /User/current': () => currentUser(user),
		[`GET /Organization/${organization.id}`]: () => ({
			json: { ...organization, settings: { oauthConfigs: [okta] } },
		}),
		'GET /ServiceAccount/': () => ({ json: [] }),
	});
	await page.goto(`/#/${organization.id}/settings`);
	const required = page.getByText('Required', { exact: true });
	await expect(required.getByRole('switch')).toBeDisabled();
	await required.hover();
	await expect(page.getByRole('tooltip')).toHaveText('Sign in via okta first to enable Required');
	user = { ...account, oauthConfigId: okta.id };
	await page.reload();
	await expect(required.getByRole('switch')).toBeEnabled();
});
