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

import { paymentReturnFor, rememberPaymentReturn } from '@/features/changeRequests/paymentReturn';
import { AddNewPaymentMethodForm } from './AddNewPaymentMethodForm';

afterEach(() => {
	cleanup();
	sessionStorage.clear();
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

	it('forgets a return note another page left, so only the page starting this redirect names where it returns', async () => {
		rememberPaymentReturn('org-a', 'f2d7a5c0-9d3b-4f1e-8a6c-1b2c3d4e5f60');
		// Stripe leaves the page to authorize, so the promise never settles here.
		state.stripe.confirmSetup.mockReturnValue(new Promise(() => {}));
		render(<AddNewPaymentMethodForm hasExistingBilling={false} onPaymentAdded={vi.fn()} />);

		await act(async () => void fireEvent.submit(screen.getByRole('button', { name: /Add Payment Method/ })));

		expect(paymentReturnFor('org-a')).toBeUndefined();
	});
});
