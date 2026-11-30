import { ChangeRequestPage } from '@/features/changeRequests/ChangeRequestPage';
import { orgLayoutRoute } from '@/features/organization/routes';
import { createRoute } from '@tanstack/react-router';

// Central-manager links agents' users here (`changeRequestLink`, central-manager#1315), so the path is stable:
// see `src/router/stableRoutes.ts`. The link carries the request's id and nothing else about the change.
export const changeRequestRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/change-requests/$changeRequestId',
	head: () => ({ meta: [{ title: 'Change Request — Harper Fabric' }] }),
	component: ChangeRequestPage,
});
