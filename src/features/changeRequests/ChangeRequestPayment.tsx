import type { ClusterChangeRequest } from '@/features/changeRequests/clusterChangeRequest';
import { forgetPaymentReturn, rememberPaymentReturn } from '@/features/changeRequests/paymentReturn';
import { PaymentMethodsDisplay } from '@/features/organization/billing/paymentMethod/PaymentMethodsDisplay';
import { Organization } from '@/integrations/api/api.patch';
import { cardOnFile } from '@/integrations/stripe/cardOnFile';
import { PaymentMethodStatus } from '@/integrations/stripe/paymentMethodStatus';
import { useCallback } from 'react';

/** The cluster form's own escape hatch: a local build with no Stripe key skips payment. */
const stripeBypassed = () => import.meta.env.DEV && !import.meta.env.VITE_PUBLIC_STRIPE_KEY;

/**
 * Central-manager's answer, or the organization's own billing record, which is the fresher of the two right after a
 * card is added here. Approving runs central-manager's billing check again either way.
 */
export function hasUsablePaymentMethod(changeRequest: ClusterChangeRequest, organization: Organization | undefined) {
	return stripeBypassed()
		|| changeRequest.hasPaymentMethod === true
		|| cardOnFile(organization)?.status === PaymentMethodStatus.PASS;
}

export function ChangeRequestPayment({
	canManageBilling,
	changeRequest,
	hasPaymentMethod,
	onReplacingPaymentMethod,
}: {
	canManageBilling: boolean;
	changeRequest: ClusterChangeRequest;
	hasPaymentMethod: boolean;
	onReplacingPaymentMethod: (replacing: boolean) => void;
}) {
	const { organizationId, id } = changeRequest;
	const onSaveStateForBillingRedirect = useCallback((redirecting: boolean) => {
		if (redirecting) {
			rememberPaymentReturn(organizationId, id);
		} else {
			forgetPaymentReturn();
		}
	}, [id, organizationId]);

	if (stripeBypassed()) {
		return <p className="text-sm text-muted-foreground">Stripe is not configured, so payment is skipped.</p>;
	}

	if (!hasPaymentMethod && !canManageBilling) {
		return (
			<p role="status" className="text-sm">
				This organization needs a payment method before the change can be approved, and only an organization admin can
				add one. Ask an admin to add it under Billing, then come back to this page.
			</p>
		);
	}

	return (
		<div>
			<p className="text-muted-foreground text-sm mb-2">
				{hasPaymentMethod ? 'Payment method' : 'Add a payment method to approve this change.'}
			</p>
			<PaymentMethodsDisplay
				onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
				onReplacingPaymentMethod={onReplacingPaymentMethod}
			/>
		</div>
	);
}
