import { apiClient } from '@/config/apiClient';
import { SchemaInvoice } from '@/integrations/api/api.gen';
import type { Organization } from '@/integrations/api/api.patch';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions } from '@tanstack/react-query';

export async function getStripeInvoices(organizationId: string): Promise<SchemaInvoice[]> {
	const { data } = await apiClient.get(`/Invoice/${organizationId}` as `/Invoice/{id}`);
	// TODO: The API isn't able to describe this array result accurately yet.
	return data as unknown as SchemaInvoice[];
}

/** Central manager answers 404 for an organization with no billing account, such as one whose card was removed. */
export function isNoBillingAccount(error: unknown): boolean {
	return errorStatus(error) === 404;
}

export function getStripeInvoicesQueryOptions(
	organization: Pick<Organization, 'id' | 'stripeId'> | undefined | false,
	refetch?: boolean,
) {
	const { id, stripeId } = organization || {};
	return queryOptions({
		// Each billing account has its own invoices, and an organization can go through several.
		queryKey: [id, 'invoices', stripeId],
		queryFn: () => getStripeInvoices(id as string),
		retry: false,
		enabled: !!id && !!stripeId,
		refetchInterval: refetch ? 10000 : undefined,
		meta: { isAnswer: isNoBillingAccount },
	});
}
