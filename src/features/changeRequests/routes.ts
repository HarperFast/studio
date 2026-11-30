import { ChangeRequestPage } from '@/features/changeRequests/ChangeRequestPage';
import { orgLayoutRoute } from '@/features/organization/routes';
import { createRoute } from '@tanstack/react-router';

// A stable external link (`src/router/stableRoutes.ts`): central-manager#1315 hands it to agents.
export const changeRequestRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/change-requests/$changeRequestId',
	head: () => ({ meta: [{ title: 'Change Request — Harper Fabric' }] }),
	component: ChangeRequestPage,
});
