import { orgLayoutRoute } from '@/features/organization/routes';
import { lazyPage } from '@/router/lazyPage';
import { createRoute } from '@tanstack/react-router';

const changeRequestPage = lazyPage(() => import('@/features/changeRequests/ChangeRequestPage'), 'ChangeRequestPage');

// A stable external link (`src/router/stableRoutes.ts`): central-manager#1315 hands it to agents.
export const changeRequestRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/change-requests/$changeRequestId',
	head: () => ({ meta: [{ title: 'Change Request — Harper Fabric' }] }),
	...changeRequestPage,
});
