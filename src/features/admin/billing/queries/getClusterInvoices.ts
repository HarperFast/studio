import { SchemaInvoice } from '@/integrations/api/api.gen';
import { getStripeInvoices } from '@/integrations/stripe/useGetStripeInvoices';
import { queryOptions } from '@tanstack/react-query';
import { AxiosError } from 'axios';

export interface ClusterInvoicesResult {
	invoices: SchemaInvoice[];
	/** True when the organization has no Stripe account to read invoices from. */
	noAccount: boolean;
}

/**
 * An organization's Stripe invoices, for matching against the invoice ids a cluster's usage rows
 * carry.
 *
 * An organization with no Stripe account answers 404 or 403, which is a normal state here and
 * resolves as `noAccount`. Any other failure rejects: the panel says the invoices could not be
 * loaded, since "no billing account" would be a wrong statement about the customer.
 */
export async function getClusterInvoices(organizationId: string): Promise<ClusterInvoicesResult> {
	try {
		return { invoices: await getStripeInvoices(organizationId), noAccount: false };
	} catch (error) {
		const status = error instanceof AxiosError ? error.response?.status : undefined;
		if (status === 403 || status === 404) { return { invoices: [], noAccount: true }; }
		throw error;
	}
}

export function getClusterInvoicesQueryOptions(organizationId: string, enabled: boolean) {
	return queryOptions({
		queryKey: ['fabric-admin', 'cluster-invoices', organizationId],
		queryFn: () => getClusterInvoices(organizationId),
		enabled,
		retry: false,
		staleTime: 60_000,
		meta: { reportsOwnFailure: true },
	});
}
