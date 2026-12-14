import { dashboardLayout } from '@/router/dashboardRoute';
import { createRoute, lazyRouteComponent } from '@tanstack/react-router';

export const NotificationsCenterPage = lazyRouteComponent(
	async () => import('@/features/notifications/index'),
	'NotificationsCenter',
);

const notificationsRoute = createRoute({
	getParentRoute: () => dashboardLayout,
	path: 'notifications',
	head: () => ({ meta: [{ title: 'Notifications — Harper Fabric' }] }),
	component: NotificationsCenterPage,
});

// Parent: dashboardLayout (keep in lockstep with rootRouteTree's addChildren).
export const notificationsRoutes = [notificationsRoute];
