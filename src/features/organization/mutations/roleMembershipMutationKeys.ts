/** On each request that adds or removes an existing user's role, so removing a member can wait for one in flight. */
export const roleMembershipMutationKey = ['roleMembership'] as const;

/**
 * On a whole removal, from reading the member's roles to revoking them, so no role is granted that it would miss.
 * Leave out `userId` to match any member of the organization.
 */
export const memberRemovalMutationKey = (organizationId: string, userId?: string) =>
	[...roleMembershipMutationKey, 'removal', organizationId, ...(userId ? [userId] : [])] as const;
