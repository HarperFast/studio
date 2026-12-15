import { clusterLayoutRoute } from '@/features/cluster/clusterLayoutRoute';
import { redirectAwayFromDeletedCluster } from '@/features/cluster/redirectAwayFromDeletedCluster';
import { orgLayoutRoute } from '@/features/organization/routes';
import { createRoute, lazyRouteComponent } from '@tanstack/react-router';

/** The pages central manager's upgrade emails link to (stableRoutes.ts), as their routes mount them. */
export const UpgradesRoutePage = lazyRouteComponent(
	async () => import('@/features/upgrades/UpgradesPage'),
	'UpgradesPage',
);
export const UpgradeHistoryRoutePage = lazyRouteComponent(
	async () => import('@/features/upgrades/UpgradeHistoryPage'),
	'UpgradeHistoryPage',
);

const upgradesRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/upgrades',
	head: () => ({ meta: [{ title: 'Upgrades — Harper Fabric' }] }),
	component: UpgradesRoutePage,
});

const clusterUpgradeHistoryRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'upgrades',
	head: () => ({ meta: [{ title: 'Upgrade History — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	component: UpgradeHistoryRoutePage,
});

const stageLinkRoute = createRoute({
	getParentRoute: () => clusterLayoutRoute,
	path: 'stage-link',
	head: () => ({ meta: [{ title: 'Stage Link — Harper Fabric' }] }),
	beforeLoad: redirectAwayFromDeletedCluster,
	component: lazyRouteComponent(async () => import('@/features/upgrades/StageLinkPage'), 'StageLinkPage'),
});

// Parent: orgLayoutRoute (keep in lockstep with rootRouteTree's addChildren).
export const organizationUpgradeRoutes = [upgradesRoute];
// Parent: clusterLayoutRoute (keep in lockstep with rootRouteTree's addChildren).
export const clusterUpgradeRoutes = [clusterUpgradeHistoryRoute, stageLinkRoute];
