import { authStore, EntityIds } from '@/features/auth/store/authStore';
import { onInstanceLogoutSubmit } from '@/integrations/api/instance/auth/onInstanceLogoutSubmit';

/**
 * Posts `logout` over the entity's own connection, except through the Fabric Connect proxy, which holds no session of
 * the user's to end (root DESIGN.md). Never rejects: callers clear local state whatever the answer.
 */
export async function logOutUnlessProxied(entityId: EntityIds, operationsUrl?: string | null): Promise<void> {
	const instanceClient = authStore.buildLogoutClient(entityId, operationsUrl ?? undefined);
	if (!instanceClient) {
		return;
	}
	try {
		await onInstanceLogoutSubmit({ instanceClient, entityId });
	} catch (err: unknown) {
		// Debug, as the store's other best-effort logouts: the RUM SDK files a console.error as an error (#1658).
		console.debug(`Failed to log out from ${entityId}, signing out locally`, err instanceof Error ? err.message : err);
	}
}
