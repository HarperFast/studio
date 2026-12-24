import { createInstanceLayoutRoute } from '@/features/instance/instanceLayoutRoute';
import { lazyPage } from '@/router/lazyPage';
import { createRoute } from '@tanstack/react-router';

const databasesPage = lazyPage(() => import('./index'), 'Databases');

export function createBrowseRouteTree(instanceLayoutRoute: ReturnType<typeof createInstanceLayoutRoute>) {
	return createRoute({
		getParentRoute: () => instanceLayoutRoute,
		path: '/databases/{-$databaseName}/{-$tableName}',
		head: () => ({ meta: [{ title: 'Databases — Harper Fabric' }] }),
		...databasesPage,
	});
}
