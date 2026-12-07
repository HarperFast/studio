import { ContactUs } from '@/components/ContactUs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AddNewPaymentMethod } from '@/features/organization/billing/paymentMethod/AddNewPaymentMethod';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useOrganizationBillingPermissions } from '@/hooks/usePermissions';
import { billedThroughStripe, isUnrestrictedOrgType } from '@/integrations/api/orgType';
import {
	translateStripePaymentMethodStatusToText,
	translateStripePaymentMethodStatusToVariant,
} from '@/integrations/stripe/translateStripePaymentMethodStatus';
import { formatMonthAndYear } from '@/lib/formatMonthAndYear';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useCallback, useState } from 'react';

interface PaymentMethodsDisplayProps {
	onSaveStateForBillingRedirect?: (redirecting: boolean) => void;
	onReplacingPaymentMethod?: (value: boolean) => void;
}

export function PaymentMethodsDisplay(props?: PaymentMethodsDisplayProps) {
	const { onSaveStateForBillingRedirect, onReplacingPaymentMethod } = props ?? {};
	const { organizationId } = useParams({ strict: false });
	const { manage } = useOrganizationBillingPermissions(organizationId);
	const { data: organization, refetch } = useQuery(getOrganizationQueryOptions(organizationId));
	const billing = organization?.billing;
	const paymentMethod = billing?.paymentMethod;
	const [replacingPaymentMethod, setReplacingPaymentMethod] = useState(false);
	const onReplacePaymentMethodClicked = useCallback(
		() => {
			setReplacingPaymentMethod(!replacingPaymentMethod);
			onReplacingPaymentMethod?.(!replacingPaymentMethod);
		},
		[onReplacingPaymentMethod, replacingPaymentMethod],
	);
	const onPaymentAdded = useCallback((added: boolean) => {
		setReplacingPaymentMethod(false);
		onReplacingPaymentMethod?.(false);
		if (added) {
			void refetch();
		}
	}, [onReplacingPaymentMethod, refetch]);

	// A contract bills an unrestricted organization's clusters. Its billing managers can still add a card:
	// moving a first cluster onto paid terms is refused without one on file. Everyone else sees the page as
	// it always was until a cluster is on paid terms and has a card to show.
	const contracted = isUnrestrictedOrgType(organization?.type);
	if (contracted && !manage && !(paymentMethod && billedThroughStripe(organization))) {
		return (
			<span>
				You are part of an enterprise organization! We don&rsquo;t currently show your payment methods on this page.
				Want to explore your solution with Harper more? <ContactUs />, we would love to talk!
			</span>
		);
	}

	const contractNote = contracted && (
		<p className="mt-2 text-sm text-muted-foreground">
			Your clusters are billed by your contract. A card here is charged only for a cluster your account team moves onto
			paid terms.
		</p>
	);

	if (paymentMethod && !replacingPaymentMethod) {
		return (
			<>
				{contractNote}
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3">
					<div className="min-w-0 space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<span className="font-medium">
								{paymentMethod.brand?.toUpperCase() ?? 'Card'} ending in {paymentMethod.last4 ?? '••••'}
							</span>
							{paymentMethod.status && (
								<Badge variant={translateStripePaymentMethodStatusToVariant(paymentMethod.status)}>
									{translateStripePaymentMethodStatusToText(paymentMethod.status)}
								</Badge>
							)}
						</div>
						{paymentMethod.expMonth && paymentMethod.expYear
							? (
								<p className="text-sm text-muted-foreground">
									Expires {formatMonthAndYear(paymentMethod.expMonth, paymentMethod.expYear)}
								</p>
							)
							: null}
					</div>
					{manage && (
						<Button variant="outline" type="button" onClick={onReplacePaymentMethodClicked}>
							Replace Payment Method
						</Button>
					)}
				</div>
			</>
		);
	}

	if (!manage) {
		return (
			<div>
				This org doesn't have a payment method, and you don't have access to add one. Please contact your administrator.
			</div>
		);
	}

	return (
		<>
			{contractNote}
			<AddNewPaymentMethod
				onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
				onPaymentAdded={onPaymentAdded}
			/>
		</>
	);
}
