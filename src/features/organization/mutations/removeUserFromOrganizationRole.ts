import { apiClient } from '@/config/apiClient';
import { roleMembershipMutationKey } from '@/features/organization/mutations/roleMembershipMutationKeys';
import { type NetworkMode, useMutation } from '@tanstack/react-query';

export async function onRemoveUserFromOrganizationRole({ roleId, userId }: { roleId: string; userId: string }) {
	// TODO: The API doesn't describe this endpoint in its docs.
	const { data } = await apiClient.delete(
		`/OrganizationRole/role/${roleId}/user/${userId}` as '/OrganizationRole/{id}',
	);
	return data;
}

export function useRemoveUserFromOrganizationRole({ networkMode }: { networkMode?: NetworkMode } = {}) {
	return useMutation<unknown, Error, { roleId: string; userId: string }>({
		mutationKey: roleMembershipMutationKey,
		networkMode,
		mutationFn: ({ roleId, userId }: {
			roleId: string;
			userId: string;
		}) => onRemoveUserFromOrganizationRole({ roleId, userId }),
	});
}
