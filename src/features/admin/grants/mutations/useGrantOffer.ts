import { apiClient } from '@/config/apiClient';
import type { paths } from '@/integrations/api/api.gen';
import { ClusterGrantOffer } from '@/integrations/api/api.patch';
import { useMutation } from '@tanstack/react-query';

export interface GrantOfferInput {
	clusterId: string;
	/** The cluster's live comp or trial; central-manager answers 409 if it is not. */
	replaceGrantId: string;
	shape: ClusterGrantOffer['shape'];
	/** Stated, never inherited: null is a comp that never ends. */
	endsAt: string | null;
	reason: string;
}

export type GrantOfferResult = ClusterGrantOffer & { clusterId: string; replacesGrantId: string; offeredAt: string };

// Staff-only and outside the published spec, so absent from the generated paths.
const OFFERS = '/Admin/ClusterGrantOffer' as unknown as keyof paths;

export async function offerGrant(input: GrantOfferInput) {
	const { data } = await apiClient.post(OFFERS, input);
	return data as unknown as GrantOfferResult;
}

export async function withdrawGrantOffer(clusterId: string) {
	const { data } = await apiClient.delete(`/Admin/ClusterGrantOffer/${clusterId}` as unknown as keyof paths);
	return data as unknown as { clusterId: string; withdrawnOfferId: string | null };
}

// The dialog shows a refusal itself; the global toast would stack a duplicate.
export function useOfferGrantMutation() {
	return useMutation<GrantOfferResult, Error, GrantOfferInput>({
		mutationFn: offerGrant,
		// Offline it fails at once rather than waiting to post an end that may have passed.
		networkMode: 'always',
		meta: { skipGlobalErrorToast: true },
	});
}

export function useWithdrawGrantOfferMutation() {
	return useMutation<Awaited<ReturnType<typeof withdrawGrantOffer>>, Error, string>({
		mutationFn: withdrawGrantOffer,
		networkMode: 'always',
		meta: { skipGlobalErrorToast: true },
	});
}
