import { expect, test } from '@playwright/test';
import {
	account,
	centralManager,
	emailedLink,
	instances,
	instancesPath,
	password,
	refusal,
	signIn,
} from './mockCentralManager';

test('signing in with an unverified email sends a new link, which opens the page first asked for', async ({ context, page }) => {
	const { id: userId, email } = account;
	const token = 'fixture.verify.token';
	const server = centralManager({
		answers: {
			'POST /Login/': () => refusal(403, 'User has not verified email address'),
			'POST /ResendVerificationEmail/': () => ({
				json: 'If an account exists with this email, a verification email will be sent',
			}),
			'PUT /VerifyEmail/': () => ({
				json: { userId, email, outcome: 'verified', signedIn: true },
				signedIn: true,
			}),
		},
	});
	await server.serve(page);
	await page.goto(`/#${instancesPath}`);
	await signIn(page);
	await expect(page.getByText(`We sent a new verification link to ${email}.`)).toBeVisible();
	const { flow } = server.writes[1].body as { flow: string };
	const link = await context.newPage();
	await server.serve(link);
	await link.goto(emailedLink('verify-email', token, flow));
	await link.getByLabel('Password', { exact: true }).fill(password);
	await link.getByRole('button', { name: 'Verify Email' }).click();
	await expect(instances(link)).toContainText('ins-one');
	expect(server.writes).toEqual([
		{ request: 'POST /Login/', body: { email, password } },
		{ request: 'POST /ResendVerificationEmail/', body: { email, flow } },
		{ request: 'PUT /VerifyEmail/', body: { token, password, flow } },
	]);
});
