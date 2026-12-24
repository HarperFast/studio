import { isDeletedCluster } from '@/config/clusterStatuses';
import { defaultInstanceRouteUpOne } from '@/config/constants';
import { ClusterInstanceSignIn } from '@/features/auth/ClusterInstanceSignIn';
import { authStore } from '@/features/auth/store/authStore';
import { appRedirectTarget } from '@/lib/urls/postSignInRedirect';
import { lazyPage } from '@/router/lazyPage';
import { createRoute, redirect } from '@tanstack/react-router';
import { clusterLayoutRoute } from './clusterLayoutRoute';
import { redirectAwayFromDeletedCluster } from './redirectAwayFromDeletedCluster';

const clusterHomePage = lazyPage(() => import('./ClusterHome'), 'ClusterHome');
const domainsPage = lazyPage(() => import('./domains/Page'), 'DomainsPage');
const finishSetupPage = lazyPage(() => import('./FinishSetup'), 'FinishSetup');
const instancesPage = lazyPage(() => import('./Instances'), 'Instances');
const recordLocksPage = lazyPage(() => import('./recordLocks/RecordLocksPage'), 'RecordLocksPage');
const scalingPage = lazyPage(() => import('./Scaling'), 'Scaling');
const startingUpPage = lazyPage(() => import('./StartingUp'), 'StartingUp');
const usagePage = lazyPage(() => import('./usage/Page'), 'UsagePage');

const clusterInstancesRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'instances',
	head: () => ({ meta: [{ title: 'Instances — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	...instancesPage,
});

const clusterStartingUpRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'starting-up',
	head: () => ({ meta: [{ title: 'Starting Up — Harper Fabric' }] }),
	...startingUpPage,
});

const clusterScalingRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'scaling',
	head: () => ({ meta: [{ title: 'Scaling — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	...scalingPage,
});

const clusterDomainsRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'domains',
	head: () => ({ meta: [{ title: 'Domains — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	...domainsPage,
});

const clusterRecordLocksRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'record-locks',
	head: () => ({ meta: [{ title: 'Record Locks — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	...recordLocksPage,
});

const clusterUsageRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'usage',
	head: () => ({ meta: [{ title: 'Usage — Harper Fabric' }] }),
	...usagePage,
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
	...finishSetupPage,
});

// The cluster home is the cluster index (/{org}/{clusterId}). The within-cluster tabs (apps,
// databases, …) live under the pathless instance layout, so they render with the instance nav; the
// home is a sibling index and renders without it.
const clusterHomeRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: '/',
	head: () => ({ meta: [{ title: 'Cluster — Harper Fabric' }] }),
	...clusterHomePage,
});

export const clusterRoutes = [
	clusterInstancesRoute,
	clusterStartingUpRoute,
	clusterScalingRoute,
	clusterDomainsRoute,
	clusterRecordLocksRoute,
	clusterUsageRoute,
	clusterFinishSetupRoute,
	clusterSignInRoute,
	instanceSignInRoute,
	clusterHomeRoute,
];
