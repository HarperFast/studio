import { apiClient } from '@/config/apiClient';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { getStripeInvoicesQueryOptions } from '@/integrations/stripe/useGetStripeInvoices';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQueryClient } from '@tanstack/react-query';

interface StripeRemoval {
	/** Off the organization already, but still to be deleted in Stripe, which central manager retries every hour. */
	removalPending: boolean;
}

export async function removeStripeFromOrganization(organizationId: string): Promise<StripeRemoval> {
	try {
		const { data } = await apiClient.delete(
			`/StripeAccount/${encodeURIComponent(organizationId)}` as '/StripeAccount/{id}',
		);
		// TODO: The API describes this answer as a 204 with no body.
		return { removalPending: (data as unknown as StripeRemoval | undefined)?.removalPending === true };
	} catch (error) {
		// No billing account left to remove: someone else got here first.
		if (errorStatus(error) === 404) { return { removalPending: false }; }
		throw error;
	}
}

export function useRemoveStripeFromOrganization(organizationId: string) {
	const queryClient = useQueryClient();
	return useMutation<StripeRemoval, Error, void>({
		meta: { skipGlobalErrorToast: true },
		mutationFn: () => removeStripeFromOrganization(organizationId),
		onError: (error) => {
			// A 409 is central manager's answer, not a failure to report.
			if (errorStatus(error) !== 409) { console.error(error); }
		},
		// After a failure too: one that got no answer may still have removed the card.
		onSettled: () => {
			// The next billing account's invoices are cached under the same key.
			queryClient.removeQueries({ queryKey: getStripeInvoicesQueryOptions(organizationId).queryKey, exact: true });
			void queryClient.invalidateQueries({
				queryKey: getOrganizationQueryOptions(organizationId).queryKey,
				exact: true,
			});
		},
	});
}
