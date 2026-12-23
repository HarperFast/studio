import { expect, type Page, test } from '@playwright/test';

export const clientSecret = 'seti_fixture_secret_fixture';

/** Stripe, for a card whose bank must authorize it: confirming leaves Studio, and the bank sends the person back. */
export const mockRedirectingStripe = (page: Page) =>
	page.addInitScript((knownSecret) => {
		const element = { mount() {}, on() {}, off() {}, update() {}, destroy() {} };
		const stripe = {
			elements: () => ({ create: () => element, update() {}, submit: async () => ({}) }),
			confirmSetup({ clientSecret, confirmParams }: { clientSecret: string; confirmParams: { return_url: string } }) {
				const back = new URL(confirmParams.return_url);
				back.searchParams.set('setup_intent', 'seti_fixture');
				back.searchParams.set('setup_intent_client_secret', clientSecret);
				back.searchParams.set('redirect_status', 'succeeded');
				location.assign(back);
				return new Promise(() => {});
			},
			retrieveSetupIntent: async (secret: string) => ({
				setupIntent: secret === knownSecret
					? { status: 'succeeded', payment_method: 'pm_fixture' }
					: { status: 'requires_payment_method', payment_method: null },
			}),
			createToken() {},
			createPaymentMethod() {},
			confirmCardPayment() {},
		};
		Object.assign(window, { Stripe: Object.assign(() => stripe, { version: 'endive' }) });
	}, clientSecret);

/** The button that adds a card. A local build without a Stripe key leaves payment out, which skips the test. */
export async function addCardButton(page: Page) {
	const button = page.getByRole('button', { name: 'Add Payment Method' });
	const leftOut = page.getByText(/^Stripe is not configured/);
	// A dev build asks for a first card's form twice, is refused once, and has it after the next ten-second poll.
	await expect(button.or(leftOut)).toBeVisible({ timeout: 20_000 });
	test.skip(await leftOut.isVisible(), 'This local build has no Stripe key.');
	return button;
}
