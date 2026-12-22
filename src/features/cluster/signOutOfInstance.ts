import { authStore } from '@/features/auth/store/authStore';
import { logOutUnlessProxied } from '@/features/cluster/logOutUnlessProxied';
import { Instance } from '@/integrations/api/api.patch';
import { getOperationsUrlForInstance } from '@/lib/urls/getOperationsUrlForInstance';

/**
 * Signs out of a single instance, and flags its cluster as signed out locally — but leaves
 * sibling instances alone. The instance-level `logout` invalidates the session on that node,
 * and the cluster FQDN load-balances across nodes, so a cluster connection left flagged as
 * signed in would hit a "Must login" error whenever the balancer routes it to the node we just
 * logged out of (#1320). Sibling instances hold their own sessions and stay signed in.
 *
 * The logout goes over the instance's own connection, not the page's: on the cluster's pages that is the cluster's, whose
 * credential or proxy can't end this instance's session (HarperFast/studio#1974).
 */
export async function signOutOfInstance({ instance }: { instance: Instance }): Promise<void> {
	await logOutUnlessProxied(instance.id, getOperationsUrlForInstance(instance));
	authStore.signOutLocally(instance.id);
	if (instance.clusterId) {
		authStore.signOutLocally(instance.clusterId);
	}
}
