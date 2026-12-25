import type { orgLayoutRoute } from '@/features/organization/routes';
import { lazyPage } from '@/router/lazyPage';
import { createRoute } from '@tanstack/react-router';

const confirmSetupIntentPage = lazyPage(() => import('./confirm/ConfirmSetupIntent'), 'ConfirmSetupIntent');
const orgBillingPage = lazyPage(() => import('./index'), 'OrgBillingIndex');
const invoicesPage = lazyPage(() => import('./invoices/Invoices'), 'Invoices');
const paymentMethodsDisplayPage = lazyPage(
	() => import('./paymentMethod/PaymentMethodsDisplay'),
	'PaymentMethodsDisplay',
);
const promoCodesPage = lazyPage(() => import('./promoCodes/PromoCodes'), 'PromoCodes');

export function createBillingRouteTree(parentRoute: typeof orgLayoutRoute) {
	const rootRoute = createRoute({
		getParentRoute: () => parentRoute,
		path: 'billing',
		head: () => ({ meta: [{ title: 'Billing — Harper Fabric' }] }),
		...orgBillingPage,
	});
	const paymentMethodsRoute = createRoute({
		getParentRoute: () => rootRoute,
		path: '/',
		head: () => ({ meta: [{ title: 'Payment Methods — Harper Fabric' }] }),
		...paymentMethodsDisplayPage,
	});
	const invoicesRoute = createRoute({
		getParentRoute: () => rootRoute,
		path: 'invoices',
		head: () => ({ meta: [{ title: 'Invoices — Harper Fabric' }] }),
		...invoicesPage,
	});
	const promoCodesRoute = createRoute({
		getParentRoute: () => rootRoute,
		path: 'promo-codes',
		head: () => ({ meta: [{ title: 'Promo Codes — Harper Fabric' }] }),
		...promoCodesPage,
	});
	const confirmRoute = createRoute({
		getParentRoute: () => rootRoute,
		path: 'confirm',
		head: () => ({ meta: [{ title: 'Confirm Payment — Harper Fabric' }] }),
		...confirmSetupIntentPage,
	});

	return rootRoute.addChildren([
		paymentMethodsRoute,
		invoicesRoute,
		promoCodesRoute,
		confirmRoute,
	]);
}
