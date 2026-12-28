import { createBillingRouteTree } from '@/features/organization/billing/routes';
import { OrgRouteError } from '@/features/organization/components/OrgRouteError';
import {
	getOrganizationQueryOptions,
	isValidOrganizationId,
} from '@/features/organization/queries/getOrganizationQuery';
import { orgsLayoutRoute } from '@/features/organizations/routes';
import { ensureRouteQueryData } from '@/router/ensureRouteQueryData';
import { lazyPage } from '@/router/lazyPage';
import { createRoute, redirect } from '@tanstack/react-router';

const orgConfigRolesPage = lazyPage(() => import('@/features/organization/roles'), 'OrgConfigRolesIndex');
const orgSettingsPage = lazyPage(() => import('@/features/organization/settings'), 'OrgSettingsIndex');
const orgConfigUsersPage = lazyPage(() => import('@/features/organization/users'), 'OrgConfigUsersIndex');

export const orgLayoutRoute = createRoute({
	getParentRoute: () => orgsLayoutRoute,
	path: '$organizationId',
	errorComponent: OrgRouteError,
	beforeLoad: async (opts) => {
		const { organizationId } = opts.params;
		// A stray `/undefined` URL would otherwise fetch `/Organization/undefined`
		// (`ensureQueryData` ignores the query's `enabled` flag). Bounce to the org
		// picker instead of rendering a broken org shell. Redirecting rather than
		// returning a partial context also keeps `organization` strictly defined
		// for every route that loads under here.
		if (!isValidOrganizationId(organizationId)) {
			throw redirect({ to: '/' });
		}
		return {
			organization: await ensureRouteQueryData(opts, getOrganizationQueryOptions(organizationId)),
		};
	},
});

const orgRolesRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/roles',
	head: () => ({ meta: [{ title: 'Organization Roles — Harper Fabric' }] }),
	...orgConfigRolesPage,
});
const orgRoleRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/roles/$orgRoleId',
	head: () => ({ meta: [{ title: 'Organization Roles — Harper Fabric' }] }),
	...orgConfigRolesPage,
});

const orgUsersRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/users',
	head: () => ({ meta: [{ title: 'Organization Users — Harper Fabric' }] }),
	...orgConfigUsersPage,
});
const orgUserRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/users/$orgUserId',
	head: () => ({ meta: [{ title: 'Organization Users — Harper Fabric' }] }),
	...orgConfigUsersPage,
});

const orgSettingsRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/settings',
	...orgSettingsPage,
});

export const orgRoutes = [
	createBillingRouteTree(orgLayoutRoute),
	orgRolesRoute,
	orgRoleRoute,
	orgUsersRoute,
	orgUserRoute,
	orgSettingsRoute,
];
