import { orgLayoutRoute } from '@/features/organization/routes';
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

const notificationSettingsRoute = createRoute({
	getParentRoute: () => orgLayoutRoute,
	path: '/settings/notifications',
	head: () => ({ meta: [{ title: 'Notification Settings — Harper Fabric' }] }),
	component: lazyRouteComponent(
		async () => import('@/features/notifications/settings/NotificationSettingsPage'),
		'NotificationSettingsPage',
	),
});

// Parent: orgLayoutRoute (keep in lockstep with rootRouteTree's addChildren).
export const organizationNotificationRoutes = [notificationSettingsRoute];
