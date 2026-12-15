import { adminRedirectFor, AdminShell } from '@/features/admin/components/AdminShell';
import { validateExceptionsSearch, validateReleasesSearch } from '@/features/admin/upgrades/searchParams';
import { dashboardLayout } from '@/router/dashboardRoute';
import { guardedAppSignIn } from '@/router/guardedAppSignIn';
import { createRoute, lazyRouteComponent, redirect } from '@tanstack/react-router';

export const adminLayoutRoute = createRoute({
	getParentRoute: () => dashboardLayout,
	path: 'admin',
	component: AdminShell,
	// A thrown redirect runs once per load; a <Navigate> in the shell re-runs on every render of the pending location.
	beforeLoad: ({ context, location }) => {
		const auth = guardedAppSignIn(context);
		if (!auth || auth.isLoading) { return; }
		const to = adminRedirectFor(auth.user, location.pathname);
		if (to) { throw redirect({ to, replace: true }); }
	},
});

// /admin itself has no page of its own: it lands on Notifications, chosen here rather than by the rail's
// (alphabetical) order. A redirect rather than a second component mount, so each section keeps exactly one
// URL (links shared before Regions existed still point at /admin/notifications). Accounts that can't see
// the target page are bounced onward by AdminShell's permission filter.
const adminIndexRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: '/',
	beforeLoad: () => {
		throw redirect({ to: '/admin/notifications' });
	},
});

const notificationsAdminRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'notifications',
	head: () => ({ meta: [{ title: 'Notifications — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/notifications/index'), 'NotificationsAdminIndex'),
});

const regionsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'regions',
	head: () => ({ meta: [{ title: 'Regions — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/regions/index'), 'RegionsIndex'),
});

const billingRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'billing',
	head: () => ({ meta: [{ title: 'Billing — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/billing/index'), 'BillingAdminIndex'),
});

const plansRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'plans',
	head: () => ({ meta: [{ title: 'Plans — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/plans/index'), 'PlansAdminIndex'),
});

const grantsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'grants',
	head: () => ({ meta: [{ title: 'Grants — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/grants/index'), 'GrantsAdminIndex'),
});

const promoCodesRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'promo-codes',
	head: () => ({ meta: [{ title: 'Promo Codes — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/promoCodes/index'), 'PromoCodesAdminIndex'),
});

const hostsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'hosts',
	head: () => ({ meta: [{ title: 'Hosts — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/hosts/index'), 'HostsIndex'),
});

// Exported for the stable-route check: Slack alerts link here.
export const MonitoringPage = lazyRouteComponent(
	async () => import('@/features/admin/monitoring/index'),
	'MonitoringPolicyAdminIndex',
);

const monitoringRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'monitoring',
	head: () => ({ meta: [{ title: 'Monitoring — Harper Fabric' }] }),
	// Set by a Slack usage alert's mute button. Id characters only: a dot segment would resolve to another endpoint.
	validateSearch: (search: Record<string, unknown>): { muteCluster?: string } => ({
		muteCluster: typeof search.muteCluster === 'string' && /^[\w-]+$/.test(search.muteCluster.trim())
			? search.muteCluster.trim()
			: undefined,
	}),
	component: MonitoringPage,
});

const usersRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'users',
	head: () => ({ meta: [{ title: 'Users — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/users/index'), 'UsersAdminLayout'),
});

const usersIndexRoute = createRoute({
	getParentRoute: () => usersRoute,
	path: '/',
	component: lazyRouteComponent(async () => import('@/features/admin/users/index'), 'UsersSearchPrompt'),
});

// Keyed by id, never by email: page URLs reach RUM and third-party pixels.
const userDetailsRoute = createRoute({
	getParentRoute: () => usersRoute,
	path: '$userId',
	head: () => ({ meta: [{ title: 'User — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/users/UserDetails'), 'UserDetailsPage'),
});

const configurationRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'configuration',
	head: () => ({ meta: [{ title: 'Configuration — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/configuration/index'), 'ConfigurationIndex'),
});

const apiTokenRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'api-token',
	head: () => ({ meta: [{ title: 'API Tokens — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/apiToken/index'), 'ApiTokenIndex'),
});

const workflowsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'workflows',
	head: () => ({ meta: [{ title: 'Workflows — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/workflows/index'), 'WorkflowsAdminIndex'),
});

// A child workflow's id contains slashes; the router encodes them into this one segment and decodes them back.
const workflowDetailRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'workflows/$workflowId',
	head: () => ({ meta: [{ title: 'Workflow — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/workflows/WorkflowDetail'), 'WorkflowDetailPage'),
});

const agentRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'agent',
	head: () => ({ meta: [{ title: 'Agent — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/agent/index'), 'AgentAdminIndex'),
});

const agentRunRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'agent/$runId',
	head: () => ({ meta: [{ title: 'Agent run — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/agent/RunDetail'), 'RunDetailPage'),
});

const upgradesOverviewRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'upgrades',
	head: () => ({ meta: [{ title: 'Upgrades — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/upgrades/overview/index'), 'UpgradesOverview'),
});

const releasesRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'upgrades/releases',
	head: () => ({ meta: [{ title: 'Releases — Harper Fabric' }] }),
	validateSearch: validateReleasesSearch,
	component: lazyRouteComponent(async () => import('@/features/admin/upgrades/releases/index'), 'ReleasesAdminPage'),
});

const blackoutsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'upgrades/blackouts',
	head: () => ({ meta: [{ title: 'Blackouts — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/upgrades/blackouts/index'), 'BlackoutsAdminPage'),
});

const exceptionsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'upgrades/exceptions',
	head: () => ({ meta: [{ title: 'Exceptions — Harper Fabric' }] }),
	validateSearch: validateExceptionsSearch,
	component: lazyRouteComponent(
		async () => import('@/features/admin/upgrades/exceptions/index'),
		'ExceptionsAdminPage',
	),
});

const staffPermissionsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'staff-permissions',
	head: () => ({ meta: [{ title: 'Staff Permissions — Harper Fabric' }] }),
	component: lazyRouteComponent(
		async () => import('@/features/admin/staffPermissions/index'),
		'StaffPermissionsAdminPage',
	),
});

const organizationsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'organizations',
	head: () => ({ meta: [{ title: 'Organizations — Harper Fabric' }] }),
	component: lazyRouteComponent(async () => import('@/features/admin/organizations/index'), 'OrganizationsAdminIndex'),
});

const organizationDetailRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: 'organizations/$organizationId',
	head: () => ({ meta: [{ title: 'Organization — Harper Fabric' }] }),
	// Another organization's page is a fresh page: a dialog left open must not carry its choice over to it.
	remountDeps: ({ params }) => params,
	component: lazyRouteComponent(
		async () => import('@/features/admin/organizations/OrganizationDetail'),
		'OrganizationDetailPage',
	),
});

// Parent: adminLayoutRoute (keep in lockstep with rootRouteTree's addChildren).
export const adminRoutes = [
	adminIndexRoute,
	notificationsAdminRoute,
	regionsRoute,
	plansRoute,
	grantsRoute,
	promoCodesRoute,
	billingRoute,
	hostsRoute,
	monitoringRoute,
	usersRoute.addChildren([usersIndexRoute, userDetailsRoute]),
	configurationRoute,
	apiTokenRoute,
	workflowsRoute,
	workflowDetailRoute,
	agentRoute,
	agentRunRoute,
	upgradesOverviewRoute,
	releasesRoute,
	blackoutsRoute,
	exceptionsRoute,
	organizationsRoute,
	organizationDetailRoute,
	staffPermissionsRoute,
];
