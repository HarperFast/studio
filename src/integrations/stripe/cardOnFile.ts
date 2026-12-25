import type { Organization } from '@/integrations/api/api.patch';

type BilledOrganization = Pick<Organization, 'billing' | 'stripeId'>;

/**
 * The card central manager can charge. Removing a payment method clears only the organization's `stripeId`
 * (`claimStripeRemoval`): the removed card's details stay in `billing`, so on their own they prove nothing.
 */
export function cardOnFile(organization: BilledOrganization | undefined) {
	return organization?.stripeId ? organization.billing?.paymentMethod : undefined;
}

export function describeCard({ brand, last4 }: NonNullable<ReturnType<typeof cardOnFile>>): string {
	return `${brand?.toUpperCase() ?? 'Card'} ending in ${last4 ?? '••••'}`;
}

export function hasRemovedCard(organization: BilledOrganization | undefined): boolean {
	return !!organization?.billing?.paymentMethod && !organization.stripeId;
}
