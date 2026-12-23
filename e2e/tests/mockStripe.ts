import type { Page } from '@playwright/test';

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
