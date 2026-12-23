import { expect, test } from '@playwright/test';
import { account, botCheckLoads, centralManager, emailedLink, password } from './mockCentralManager';

test('the link emailed after a sign-up signs the new customer in, with nothing more to type', async ({ context, page }) => {
	const { id, email, firstname, lastname } = account;
	const token = 'fixture.verify.token';
	const browserProof = 'fixture-proof';
	const server = centralManager({
		// Whoever has just signed up belongs to no organization yet.
		user: { ...account, roles: {} },
		answers: {
			'POST /User/': () => ({
				status: 202,
				json: 'Check your email to continue signing up',
				headers: {
					'x-signup-browser-proof': browserProof,
					'access-control-expose-headers': 'x-signup-browser-proof',
				},
			}),
			'PUT /VerifyEmail/': (body) => {
				const signedIn = body.browserProof === browserProof;
				const outcome = signedIn ? 'verified' : 'password_required';
				return { json: { userId: id, email, outcome, signedIn }, signedIn };
			},
		},
	});
	await server.serve(page);
	await page.goto('/#/sign-up');
	await page.getByRole('checkbox', { name: /^I accept/ }).first().check();
	await page.getByLabel('First Name').fill(firstname);
	await page.getByLabel('Last Name').fill(lastname);
	await page.getByLabel('Email').fill(email);
	await page.getByLabel('Password', { exact: true }).fill(password);
	await page.getByLabel('Confirm Password', { exact: true }).fill(password);
	await botCheckLoads(page);
	await page.getByRole('button', { name: 'Sign Up For Free' }).click();
	await expect(page.getByRole('heading', { name: 'Check your email!' })).toBeVisible();
	const link = await context.newPage();
	await server.serve(link);
	await link.goto(emailedLink('verify-email', token));
	await expect(link.getByRole('heading', { name: 'Create an organization' })).toBeVisible();
	expect(server.writes).toEqual([
		{
			request: 'POST /User/',
			body: { email, firstname, lastname, password, captchaToken: server.captchaToken('signup') },
		},
		{ request: 'PUT /VerifyEmail/', body: { token, browserProof } },
	]);
});
