import { expect, type Page, test } from '@playwright/test';
import {
	account,
	botCheckLoads,
	centralManager,
	emailedLink,
	instances,
	instancesPath,
	refusal,
} from './mockCentralManager';
import { rememberAppSignIn } from './signInMarkers';

const token = 'fixture.reset.token';
const newPassword = 'another made-up passphrase';

async function resetPassword(page: Page) {
	await page.getByLabel('New Password', { exact: true }).fill(newPassword);
	await page.getByLabel('Confirm Password', { exact: true }).fill(newPassword);
	await page.getByRole('button', { name: 'Submit New Password' }).click();
}

test('a forgotten password is reset from the emailed link, and the new one opens the page first asked for', async ({ context, page }) => {
	const server = centralManager({
		answers: {
			'POST /ForgotPassword/': () => ({
				json: 'If an account exists with this email, a password reset link will be sent',
			}),
			'PUT /ResetPassword/': () => ({ json: { userId: account.id, email: account.email } }),
			'POST /Login/': (body) =>
				body.password === newPassword
					? { json: account, signedIn: true }
					: refusal(401, 'Invalid email or password'),
		},
	});
	await server.serve(page);
	await page.goto(`/#${instancesPath}`);
	await page.getByLabel('Email').fill(account.email);
	await page.getByRole('link', { name: 'Forgot password?' }).click();
	const send = page.getByRole('button', { name: 'Send Password Reset Email' });
	await expect(send).toBeVisible();
	await botCheckLoads(page);
	await send.click();
	await expect(page.getByText('a password reset link will be sent')).toBeVisible();
	const { flow } = server.writes[0].body as { flow: string };
	const link = await context.newPage();
	await server.serve(link);
	await link.goto(emailedLink('reset-password', token, flow));
	await resetPassword(link);
	await link.getByLabel('Password', { exact: true }).fill(newPassword);
	await link.getByRole('button', { name: 'Sign In', exact: true }).click();
	await expect(instances(link)).toContainText('ins-one');
	expect(server.writes).toEqual([
		{
			request: 'POST /ForgotPassword/',
			body: { email: account.email, flow, captchaToken: server.captchaToken('forgot_password') },
		},
		{ request: 'PUT /ResetPassword/', body: { token, newPassword } },
		{ request: 'POST /Login/', body: { email: account.email, password: newPassword } },
	]);
});

test('an expired reset link says so, and leaves a signed-in visitor signed in', async ({ page }) => {
	const server = centralManager({
		signedIn: true,
		answers: { 'PUT /ResetPassword/': () => refusal(401, 'Invalid or expired reset token') },
	});
	await server.serve(page);
	await rememberAppSignIn(page);
	await page.goto(emailedLink('reset-password', token));
	await resetPassword(page);
	await expect(page.getByText('Invalid or expired reset token')).toBeVisible();
	await page.goto(`/#${instancesPath}`);
	await expect(instances(page)).toContainText('ins-one');
});
