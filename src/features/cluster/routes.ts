import { isDeletedCluster } from '@/config/clusterStatuses';
import { defaultInstanceRouteUpOne, scheduledScalingEnabled } from '@/config/constants';
import { ClusterInstanceSignIn } from '@/features/auth/ClusterInstanceSignIn';
import { authStore } from '@/features/auth/store/authStore';
import { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { appRedirectTarget } from '@/lib/urls/postSignInRedirect';
import { createRoute, lazyRouteComponent, redirect } from '@tanstack/react-router';
import { ClusterHome } from './ClusterHome';
import { clusterLayoutRoute } from './clusterLayoutRoute';
import { DomainsPage } from './domains/Page';
import { FinishSetup } from './FinishSetup';
import { Instances } from './Instances';
import { RecordLocksPage } from './recordLocks/RecordLocksPage';
import { redirectAwayFromDeletedCluster } from './redirectAwayFromDeletedCluster';
import { Scaling } from './Scaling';
import { StartingUp } from './StartingUp';
import { UsagePage } from './usage/Page';

const clusterInstancesRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'instances',
	head: () => ({ meta: [{ title: 'Instances — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	component: Instances,
});

const clusterStartingUpRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'starting-up',
	head: () => ({ meta: [{ title: 'Starting Up — Harper Fabric' }] }),
	component: StartingUp,
});

const clusterScalingRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'scaling',
	head: () => ({ meta: [{ title: 'Scaling — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	component: Scaling,
});

/**
 * A deep link opens Scheduled scaling only where its menu entry shows: a live, managed cluster. The page itself sends
 * anyone who can't view the cluster to the overview.
 */
export function redirectAwayFromUnschedulableCluster(
	{ context, params }: {
		context?: { cluster?: Cluster };
		params: { organizationId: string; clusterId: string };
	},
) {
	redirectAwayFromDeletedCluster({ context, params });
	if (clusterIsSelfManaged(context?.cluster)) {
		throw redirect({ to: `/${params.organizationId}/${params.clusterId}` });
	}
}

// Built only with the flag on, and loaded on first visit, so a build without it carries no route to the page.
const clusterScheduledScalingRoutes = scheduledScalingEnabled
	? [createRoute({
		getParentRoute: () => clusterLayoutRoute,
		path: 'scheduled-scaling',
		head: () => ({ meta: [{ title: 'Scheduled scaling — Harper Fabric' }] }),
		beforeLoad: redirectAwayFromUnschedulableCluster,
		component: lazyRouteComponent(
			async () => import('./scheduledScaling/ScheduledScalingPage'),
			'ScheduledScalingPage',
		),
	})]
	: [];

const clusterDomainsRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'domains',
	head: () => ({ meta: [{ title: 'Domains — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	component: DomainsPage,
});

const clusterRecordLocksRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'record-locks',
	head: () => ({ meta: [{ title: 'Record Locks — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	component: RecordLocksPage,
});

const clusterUsageRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'usage',
	head: () => ({ meta: [{ title: 'Usage — Harper Fabric' }] }),
	component: UsagePage,
});

// These guards intentionally read live `authStore` state rather than the `context.authentication`
// snapshot. Clicking "Direct Sign In" clears the connection synchronously, but the router context
// lags (authStore notifies its listeners asynchronously), so the snapshot still shows the old user
// — which would bounce us off the sign-in form and back into Fabric Connect (HarperFast/studio#1333).

export function redirectAwayFromSignInIfConnected(
	{ context, location, params }: {
		context?: { cluster?: { status?: string; terminatedAt?: string } };
		location?: { search?: { redirect?: string } };
		params: { clusterId: string };
	},
) {
	// A terminated cluster's sign-in page explains that it is gone; a stale connection must not bounce
	// the user past that into pages that would call the deleted host.
	if (isDeletedCluster(context?.cluster)) {
		return;
	}
	const isFabricConnect = authStore.checkForFabricConnect(params.clusterId);
	if (authStore.getConnectionById(params.clusterId).user && !isFabricConnect) {
		const target = appRedirectTarget(location?.search?.redirect);
		if (target) {
			throw redirect({ href: target });
		}
		throw redirect({ to: defaultInstanceRouteUpOne });
	}
}

export function redirectAwayFromInstanceSignInIfConnected(
	{ context, location, params }: {
		context?: { cluster?: { status?: string; terminatedAt?: string } };
		location?: { search?: { redirect?: string } };
		params: { clusterId: string; instanceId: string };
	},
) {
	if (isDeletedCluster(context?.cluster)) {
		return;
	}
	// Key off the instance's OWN state, mirroring the cluster guard. The parent cluster's Fabric Connect
	// flag must not suppress the redirect for an instance that is directly connected in its own right.
	const isFabricConnect = authStore.checkForFabricConnect(params.instanceId);
	if (authStore.getConnectionById(params.instanceId).user && !isFabricConnect) {
		const target = appRedirectTarget(location?.search?.redirect);
		if (target) {
			throw redirect({ href: target });
		}
		throw redirect({ to: defaultInstanceRouteUpOne });
	}
}

const clusterSignInRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'sign-in',
	head: () => ({ meta: [{ title: 'Sign In — Harper Fabric' }] }),
	component: ClusterInstanceSignIn,
	beforeLoad: redirectAwayFromSignInIfConnected,
});

const instanceSignInRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'instance/$instanceId/sign-in',
	head: () => ({ meta: [{ title: 'Sign In — Harper Fabric' }] }),
	component: ClusterInstanceSignIn,
	beforeLoad: redirectAwayFromInstanceSignInIfConnected,
});

const clusterFinishSetupRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'finish-setup',
	head: () => ({ meta: [{ title: 'Create Admin User — Harper Fabric' }] }),
	component: FinishSetup,
});

// The cluster home is the cluster index (/{org}/{clusterId}). The within-cluster tabs (apps,
// databases, …) live under the pathless instance layout, so they render with the instance nav; the
// home is a sibling index and renders without it.
const clusterHomeRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: '/',
	head: () => ({ meta: [{ title: 'Cluster — Harper Fabric' }] }),
	component: ClusterHome,
});

export const clusterRoutes = [
	clusterInstancesRoute,
	clusterStartingUpRoute,
	clusterScalingRoute,
	...clusterScheduledScalingRoutes,
	clusterDomainsRoute,
	clusterRecordLocksRoute,
	clusterUsageRoute,
	clusterFinishSetupRoute,
	clusterSignInRoute,
	instanceSignInRoute,
	clusterHomeRoute,
];
