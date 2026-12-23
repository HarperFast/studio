import { expect, type Page, test } from '@playwright/test';
import { refusal } from './mockCentralManager';
import { organization } from './mockStudio';

export const newClientSecret = () => `seti_${crypto.randomUUID()}`;

/** Answers `POST /Payment/`: a new setup intent every time, so only the one that was confirmed has the card. */
export const newSetupIntent = ({ organizationId }: Record<string, unknown>) =>
	organizationId === organization.id ? { json: { clientSecret: newClientSecret() } } : refusal(403, 'Forbidden');

/** Stripe, for a card whose bank must authorize it: confirming leaves Studio, and the bank sends the person back. */
export const mockRedirectingStripe = (page: Page) =>
	page.addInitScript(() => {
		const element = { mount() {}, on() {}, off() {}, update() {}, destroy() {} };
		const stripe = {
			elements: () => ({ create: () => element, update() {}, submit: async () => ({}) }),
			confirmSetup({ clientSecret, confirmParams }: { clientSecret?: string; confirmParams: { return_url: string } }) {
				if (!clientSecret?.startsWith('seti_')) {
					throw new Error('Not the secret of a setup intent');
				}
				sessionStorage.setItem('confirmed setup intent', clientSecret);
				const back = new URL(confirmParams.return_url);
				back.searchParams.set('setup_intent', 'seti_fixture');
				back.searchParams.set('setup_intent_client_secret', clientSecret);
				back.searchParams.set('redirect_status', 'succeeded');
				location.assign(back);
				return new Promise(() => {});
			},
			retrieveSetupIntent: async (secret: string) => ({
				setupIntent: secret === sessionStorage.getItem('confirmed setup intent')
					? { status: 'succeeded', payment_method: 'pm_fixture' }
					: { status: 'requires_payment_method', payment_method: null },
			}),
			createToken() {},
			createPaymentMethod() {},
			confirmCardPayment() {},
		};
		Object.assign(window, { Stripe: Object.assign(() => stripe, { version: 'endive' }) });
	});

export async function addCardButton(page: Page) {
	const button = page.getByRole('button', { name: 'Add Payment Method' });
	const leftOut = page.getByText(/^Stripe is not configured/);
	// A dev build asks for a first card's form twice, is refused once, and has it after the next ten-second poll.
	await expect(button.or(leftOut)).toBeVisible({ timeout: 20_000 });
	test.skip(await leftOut.isVisible(), 'This local build has no Stripe key.');
	return button;
}
