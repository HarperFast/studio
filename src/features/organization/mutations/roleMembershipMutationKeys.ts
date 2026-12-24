export const roleMembershipMutationKey = ['roleMembership'] as const;

/** Held from reading the member's roles until they're revoked, so this tab can't add one the removal would miss. */
export const memberRemovalMutationKey = (organizationId: string, userId?: string) =>
	[...roleMembershipMutationKey, 'removal', organizationId, ...(userId ? [userId] : [])] as const;
