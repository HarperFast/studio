import { Button } from '@/components/ui/button';
import { forgetPaymentReturn } from '@/features/changeRequests/paymentReturn';
import { useProcessStripePaymentMethod } from '@/integrations/stripe/useProcessStripePaymentMethod';

import { useStripeOptions } from '@/integrations/stripe/useStripeOptions';
import { AddressElement, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import type { SetupIntentResult } from '@stripe/stripe-js';
import { useParams } from '@tanstack/react-router';
import { Save } from 'lucide-react';
import { FormEvent, useCallback, useState } from 'react';
import { toast } from 'sonner';

interface AddNewPaymentMethodFormProps {
	readonly hasExistingBilling: boolean;
	readonly onPaymentAdded: (added: boolean) => void;
	readonly onSaveStateForBillingRedirect?: (redirecting: boolean) => void;
}

export function AddNewPaymentMethodForm({
	hasExistingBilling,
	onPaymentAdded,
	onSaveStateForBillingRedirect,
}: AddNewPaymentMethodFormProps) {
	const { organizationId } = useParams({ strict: false });
	const stripe = useStripe();
	const stripeOptions = useStripeOptions();
	const elements = useElements();
	const [loading, setLoading] = useState(false);
	const processStripePaymentMethod = useProcessStripePaymentMethod(organizationId);

	const onCancelClicked = useCallback(() => {
		onPaymentAdded(false);
	}, [onPaymentAdded]);

	const onSubmitAddPaymentMethod = useCallback(async (evt: FormEvent) => {
		evt.preventDefault();
		if (!stripe || !elements) {
			return;
		}
		setLoading(true);

		await elements.submit();
		// Only the page that starts this redirect may name where it returns to.
		forgetPaymentReturn();
		onSaveStateForBillingRedirect?.(true);
		let result: SetupIntentResult;
		try {
			result = await stripe.confirmSetup({
				clientSecret: stripeOptions.clientSecret!,
				elements,
				redirect: 'if_required',
				// If you want to test the redirect, this will force it to happen.
				// redirect: 'always' as 'if_required',
				confirmParams: {
					return_url: `${window.location.origin}/#/${organizationId}/billing/confirm`,
				},
			});
		} catch (error) {
			// Nothing left the page, so the state saved for a return from Stripe would only mislead a later payment.
			console.error(error);
			toast.error('Stripe could not confirm the payment method. Please try again.');
			setLoading(false);
			onSaveStateForBillingRedirect?.(false);
			return;
		}

		if (result.error) {
			console.error(result.error.message);
			toast.error(result.error.message);
			setLoading(false);
			onSaveStateForBillingRedirect?.(false);
		} else if (result.setupIntent.payment_method) {
			processStripePaymentMethod(result.setupIntent.payment_method, onPaymentAdded);
			onSaveStateForBillingRedirect?.(false);
		} else {
			// For some payment methods, they will be redirected to an intermediate site first to authorize the
			// payment, then redirected to the `return_url`.
		}
	}, [
		elements,
		onPaymentAdded,
		onSaveStateForBillingRedirect,
		organizationId,
		processStripePaymentMethod,
		stripe,
		stripeOptions.clientSecret,
	]);

	return (
		<form
			id="billing-add-payment-method-form"
			name="billing-add-payment-method-form"
			onSubmit={onSubmitAddPaymentMethod}
			className="max-w-xl"
		>
			<PaymentElement />
			<AddressElement options={{ mode: 'billing' }} />

			<div className="mt-4 flex flex-wrap items-center gap-3">
				<Button disabled={!stripe || !elements || loading} variant="submit">
					<Save /> Add Payment Method
				</Button>
				{hasExistingBilling && (
					<>
						<div className="text-xs text-muted-foreground">Your existing payment method will be overwritten.</div>
						<Button variant="defaultOutline" type="button" onClick={onCancelClicked}>Cancel</Button>
					</>
				)}
			</div>
		</form>
	);
}
