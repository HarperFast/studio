import { createInstanceLayoutRoute } from '@/features/instance/instanceLayoutRoute';
import { validateLogSearch } from '@/features/instance/log/logView';
import { lazyPage } from '@/router/lazyPage';
import { createRoute } from '@tanstack/react-router';

const logsPage = lazyPage(() => import('@/features/instance/log/index'), 'Logs');

export function createLogRouteTree(instanceLayoutRoute: ReturnType<typeof createInstanceLayoutRoute>) {
	return createRoute({
		getParentRoute: () => instanceLayoutRoute,
		path: 'logs',
		validateSearch: validateLogSearch,
		head: () => ({ meta: [{ title: 'Logs — Harper Fabric' }] }),
		...logsPage,
	});
}
