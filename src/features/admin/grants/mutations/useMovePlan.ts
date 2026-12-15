import { apiClient } from '@/config/apiClient';
import type { paths } from '@/integrations/api/api.gen';
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { useMutation } from '@tanstack/react-query';

export interface MovePlanInput {
	clusterId: string;
	/** The cluster's live comp or trial; central-manager answers 409 if it is not. */
	replaceGrantId: string;
	/** One entry per region the cluster runs in: its region and quantity, with the target plan. */
	shape: { planId: string; regionId: string; quantity?: number }[];
	/** Left out, a comp-to-comp move keeps the old comp's end; null makes the new comp open-ended. */
	endsAt?: string | null;
	reason: string;
}

/** The comp the move wrote, and the grant it retired. */
export type MovePlanResult = AdminClusterGrant & { replacedGrantId: string };

const GRANTS_COLLECTION = '/Admin/ClusterGrant' as unknown as keyof paths;

/**
 * POST /Admin/ClusterGrant with `movePlan: true` → moves the cluster onto `shape` under a new comp. The plan change
 * runs with the comp as its cover, so nothing is charged, and the comp replaces the live grant only if the change goes
 * through. Needs `grant:write`.
 */
export async function moveGrantPlan({ clusterId, replaceGrantId, shape, endsAt, reason }: MovePlanInput) {
	const { data } = await apiClient.post(GRANTS_COLLECTION, {
		clusterId,
		source: 'comped',
		replaceGrantId,
		movePlan: true,
		shape,
		...(endsAt !== undefined ? { endsAt } : {}),
		reason,
	});
	return data as unknown as MovePlanResult;
}

export function useMovePlanMutation() {
	// The dialog shows the refusal itself; the global toast would stack a duplicate.
	return useMutation<MovePlanResult, Error, MovePlanInput>({
		mutationFn: moveGrantPlan,
		meta: { skipGlobalErrorToast: true },
	});
}
