import { ContactUs } from '@/components/ContactUs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AddNewPaymentMethod } from '@/features/organization/billing/paymentMethod/AddNewPaymentMethod';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useOrganizationBillingPermissions } from '@/hooks/usePermissions';
import { billedThroughStripe, isUnrestrictedOrgType } from '@/integrations/api/orgType';
import { type CardOnFile, cardOnFile, describeCard, hasRemovedCard } from '@/integrations/stripe/cardOnFile';
import {
	translateStripePaymentMethodStatusToText,
	translateStripePaymentMethodStatusToVariant,
} from '@/integrations/stripe/translateStripePaymentMethodStatus';
import { formatMonthAndYear } from '@/lib/formatMonthAndYear';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { CreditCard, Trash } from 'lucide-react';
import { useCallback, useState } from 'react';

interface PaymentMethodsDisplayProps {
	onSaveStateForBillingRedirect?: (redirecting: boolean) => void;
	onReplacingPaymentMethod?: (value: boolean) => void;
	/** Offers removal beside the card. Left out where a card is needed to go on, such as the cluster form. */
	onRemoveClicked?: (card: CardOnFile) => void;
	removed?: { stripeId: string | undefined; pending: boolean };
}

export function PaymentMethodsDisplay(props?: PaymentMethodsDisplayProps) {
	const { onSaveStateForBillingRedirect, onReplacingPaymentMethod, onRemoveClicked, removed } = props ?? {};
	const { organizationId } = useParams({ strict: false });
	const { manage } = useOrganizationBillingPermissions(organizationId);
	const { data: organization, refetch } = useQuery(getOrganizationQueryOptions(organizationId));
	// A central manager node yet to replicate the removal still names the removed account.
	const stillNamesRemoved = !!removed && organization?.stripeId === removed.stripeId;
	const paymentMethod = stillNamesRemoved ? undefined : cardOnFile(organization);
	const [openForm, setOpenForm] = useState<'add' | 'replace'>();
	const onOpenForm = useCallback((form: 'add' | 'replace') => {
		setOpenForm(form);
		onReplacingPaymentMethod?.(true);
	}, [onReplacingPaymentMethod]);
	const onPaymentAdded = useCallback(async (added: boolean) => {
		// Closing the form first would show the card it replaced, or that there is none.
		if (added) { await refetch(); }
		setOpenForm(undefined);
		onReplacingPaymentMethod?.(false);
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

	if (paymentMethod && !openForm) {
		return (
			<>
				{contractNote}
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3">
					<div className="min-w-0 space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<span className="font-medium">{describeCard(paymentMethod)}</span>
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
					<div className="flex flex-wrap gap-3">
						{manage && (
							<Button variant="outline" type="button" onClick={() => onOpenForm('replace')}>
								Replace Payment Method
							</Button>
						)}
						{onRemoveClicked && (
							<Button
								variant="destructiveOutline"
								type="button"
								onClick={() => onRemoveClicked(paymentMethod)}
							>
								<Trash /> Remove payment method
							</Button>
						)}
					</div>
				</div>
			</>
		);
	}

	// The form opens a new billing account as soon as it loads, so after a removal it waits to be asked for.
	if ((removed || hasRemovedCard(organization)) && !openForm) {
		return (
			<>
				{contractNote}
				<div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
					<div role="status" className="space-y-1">
						<p className="font-medium">The payment method was removed.</p>
						<p className="max-w-prose text-sm text-muted-foreground">
							{removed?.pending
								? "This organization no longer uses the card. Our payment provider hasn't finished deleting it, so we'll try again every hour until it has. Come back after that to add another card."
								: manage
								? 'This organization has no card on file.'
								: "This organization has no card on file, and you don't have access to add one. Please contact your administrator."}
						</p>
					</div>
					{manage && !removed?.pending && (
						<Button
							variant="outline"
							type="button"
							disabled={stillNamesRemoved}
							onClick={() => onOpenForm('add')}
						>
							<CreditCard /> Add a payment method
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
				replacing={openForm === 'replace'}
				onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
				onPaymentAdded={onPaymentAdded}
			/>
		</>
	);
}
