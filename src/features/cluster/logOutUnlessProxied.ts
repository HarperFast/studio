import { connectsThroughProxy, getInstanceClient } from '@/config/getInstanceClient';
import { EntityIds } from '@/features/auth/store/authStore';
import { onInstanceLogoutSubmit } from '@/integrations/api/instance/auth/onInstanceLogoutSubmit';

/**
 * Posts `logout` over the entity's own connection, unless that connection goes through the Fabric Connect proxy, which
 * holds no session of the user's to end (root DESIGN.md). Never rejects: callers clear local state whatever the answer.
 */
export async function logOutUnlessProxied(entityId: EntityIds, operationsUrl?: string | null): Promise<void> {
	if (connectsThroughProxy(entityId)) {
		return;
	}
	try {
		await onInstanceLogoutSubmit({ instanceClient: getInstanceClient({ id: entityId, operationsUrl }), entityId });
	} catch {
		// Ignore: the caller clears local state regardless of the server response.
	}
}
