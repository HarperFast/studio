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
		const { data } = await apiClient.delete(`/StripeAccount/${organizationId}` as '/StripeAccount/{id}');
		// TODO: The API describes this answer as a 204 with no body.
		return { removalPending: (data as unknown as StripeRemoval | undefined)?.removalPending === true };
	} catch (error) {
		// No billing account left to remove: someone else got here first.
		if (errorStatus(error) === 404) { return { removalPending: false }; }
		throw error;
	}
}

/** The dialog that calls this shows its failure, so no toast repeats it. */
export function useRemoveStripeFromOrganization(organizationId: string) {
	const queryClient = useQueryClient();
	return useMutation<StripeRemoval, Error, void>({
		meta: { skipGlobalErrorToast: true },
		mutationFn: () => removeStripeFromOrganization(organizationId),
		// The next billing account's invoices are cached under the same key.
		onSuccess: () => {
			queryClient.removeQueries({ queryKey: getStripeInvoicesQueryOptions(organizationId).queryKey, exact: true });
		},
		// After a failure too: one that got no answer may still have removed the card.
		onSettled: () => {
			void queryClient.invalidateQueries({
				queryKey: getOrganizationQueryOptions(organizationId).queryKey,
				exact: true,
			});
		},
	});
}
