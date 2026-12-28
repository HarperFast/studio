import type { Organization } from '@/integrations/api/api.patch';

type BilledOrganization = Pick<Organization, 'billing' | 'stripeId'>;
export type CardOnFile = NonNullable<ReturnType<typeof cardOnFile>>;

/**
 * The card central manager can charge. Removing a payment method clears only the organization's `stripeId`
 * (`claimStripeRemoval`): the removed card's details stay in `billing`, so on their own they prove nothing.
 */
export function cardOnFile(organization: BilledOrganization | undefined) {
	return organization?.stripeId ? organization.billing?.paymentMethod : undefined;
}

export function describeCard({ brand, last4 }: CardOnFile): string {
	return `${brand?.toUpperCase() ?? 'Card'} ending in ${last4 ?? '••••'}`;
}

/** A renewed card can keep its number, so its expiry counts too. */
export function isSameCard(a: CardOnFile, b: CardOnFile | undefined): boolean {
	return !!b && describeCard(a) === describeCard(b) && a.expMonth === b.expMonth && a.expYear === b.expYear;
}

export function hasRemovedCard(organization: BilledOrganization | undefined): boolean {
	return !!organization?.billing?.paymentMethod && !organization.stripeId;
}
