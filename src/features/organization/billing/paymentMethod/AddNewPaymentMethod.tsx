import { AddNewPaymentMethodForm } from '@/features/organization/billing/paymentMethod/AddNewPaymentMethodForm';
import { StripeWrapper } from '@/integrations/stripe/StripeContext';

interface AddNewPaymentMethodProps {
	readonly onPaymentAdded: (added: boolean) => void;
	readonly onSaveStateForBillingRedirect?: (redirecting: boolean) => void;
	/** The new card takes the place of one on file. */
	readonly replacing: boolean;
}

export function AddNewPaymentMethod(
	{ onPaymentAdded, onSaveStateForBillingRedirect, replacing }: AddNewPaymentMethodProps,
) {
	return (
		<StripeWrapper>
			<div className="mt-2 mb-6">
				{!replacing && 'You currently have no payment method on file. Please fill out the secure form below.'}
			</div>
			<AddNewPaymentMethodForm
				hasExistingBilling={replacing}
				onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
				onPaymentAdded={onPaymentAdded}
			/>
		</StripeWrapper>
	);
}
