import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { authStore, type EntityIds } from '@/features/auth/store/authStore';
import { useMutation } from '@tanstack/react-query';

export interface AlterUserRequestBody extends InstanceClientConfig {
	/** The entity `instanceClient` is for, so a sign-in there as this user goes on with a new password. */
	entityId?: EntityIds;
	username?: string;
	password?: string;
	role?: string;
	active?: boolean;
}

interface AlterUserResponse {
	message: string;
	skipped_hashes: string[];
	txn_time: number;
	update_hashes: string[];
}

export async function onAlterUser({
	entityId,
	username,
	password,
	role,
	active,
	instanceClient,
}: AlterUserRequestBody): Promise<AlterUserResponse> {
	const alter = async () => {
		const { data } = await instanceClient.post('/', {
			operation: 'alter_user',
			username,
			password,
			role,
			active,
		});
		return data as AlterUserResponse;
	};
	// Only when this client sends that user's password: a proxied one never does, whatever is still stored.
	return entityId && password && username && instanceClient.defaults.auth?.username === username
		? authStore.changePassword(entityId, instanceClient.defaults.baseURL, { username, password }, alter)
		: alter();
}

export function useAlterUser() {
	return useMutation({
		mutationFn: onAlterUser,
	});
}
