import { apiClient } from '@/config/apiClient';
import { useMutation } from '@tanstack/react-query';

export async function onRemoveUserFromOrganizationRole({ roleId, userId }: { roleId: string; userId: string }) {
	// TODO: The API doesn't describe this endpoint in its docs.
	const { data } = await apiClient.delete(
		`/OrganizationRole/role/${roleId}/user/${userId}` as '/OrganizationRole/{id}',
	);
	return data;
}

/** Marks any change to who holds a role in flight, added or removed, so removing a member can wait for it. */
export const roleMembershipMutationKey = ['roleMembership'] as const;

export function useRemoveUserFromOrganizationRole() {
	return useMutation<unknown, Error, { roleId: string; userId: string }>({
		mutationKey: roleMembershipMutationKey,
		mutationFn: ({ roleId, userId }: {
			roleId: string;
			userId: string;
		}) => onRemoveUserFromOrganizationRole({ roleId, userId }),
	});
}
