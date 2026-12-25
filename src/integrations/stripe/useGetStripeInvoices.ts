import { apiClient } from '@/config/apiClient';
import { SchemaInvoice } from '@/integrations/api/api.gen';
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

export function getStripeInvoicesQueryOptions(organizationId: string | undefined | false, refetch?: boolean) {
	return queryOptions({
		queryKey: [organizationId, 'invoices'],
		queryFn: () => getStripeInvoices(organizationId as string),
		retry: false,
		enabled: !!organizationId,
		refetchInterval: refetch ? 10000 : undefined,
		meta: { isAnswer: isNoBillingAccount },
	});
}
