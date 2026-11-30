// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	stripe: { confirmSetup: vi.fn() },
	elements: { submit: vi.fn() },
	toastError: vi.fn(),
}));
vi.mock('@stripe/react-stripe-js', () => ({
	useStripe: () => state.stripe,
	useElements: () => state.elements,
	PaymentElement: () => null,
	AddressElement: () => null,
}));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-a' }) }));
vi.mock(
	'@/integrations/stripe/useStripeOptions',
	() => ({ useStripeOptions: () => ({ clientSecret: 'seti_secret' }) }),
);
vi.mock('@/integrations/stripe/useProcessStripePaymentMethod', () => {
	const process = vi.fn();
	return { useProcessStripePaymentMethod: () => process };
});
vi.mock('sonner', () => ({ toast: { error: state.toastError } }));

import { AddNewPaymentMethodForm } from './AddNewPaymentMethodForm';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	state.stripe.confirmSetup.mockReset();
	state.elements.submit.mockReset();
	state.toastError.mockReset();
});

describe('AddNewPaymentMethodForm', () => {
	it('drops the state saved for a Stripe return when confirming throws, and lets the person try again', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		state.stripe.confirmSetup.mockRejectedValue(new Error('network'));
		const onSave = vi.fn();
		render(
			<AddNewPaymentMethodForm
				hasExistingBilling={false}
				onPaymentAdded={vi.fn()}
				onSaveStateForBillingRedirect={onSave}
			/>,
		);

		await act(async () => void fireEvent.submit(screen.getByRole('button', { name: /Add Payment Method/ })));

		expect(onSave.mock.calls).toEqual([[true], [false]]);
		expect(state.toastError).toHaveBeenCalled();
		expect((screen.getByRole('button', { name: /Add Payment Method/ }) as HTMLButtonElement).disabled).toBe(false);
	});
});
