export const roleMembershipMutationKey = ['roleMembership'] as const;

/** Held while a removal reads a member's roles and revokes them. What adds a role waits, or the removal could miss it. */
export const memberRemovalMutationKey = (organizationId: string, userId?: string) =>
	[...roleMembershipMutationKey, 'removal', organizationId, ...(userId ? [userId] : [])] as const;
