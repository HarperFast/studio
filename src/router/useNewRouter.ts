import { ErrorComponent } from '@/components/ErrorComponent';
import { NotFoundComponent } from '@/components/NotFoundComponent';
import { AuthenticatedConnection, authStore, EntityIds, OverallAppSignIn } from '@/features/auth/store/authStore';
import { browserIsTouchBased } from '@/lib/browserIsTouchBased';
import { reportPossibleStaleDeploy } from '@/lib/installStaleDeployReload';
import { queryClient } from '@/react-query/queryClient';
import { loadLazyPagesInBackground } from '@/router/lazyPage';
import { rootRouteTree } from '@/router/rootRouteTree';
import { parseSearch, stringifySearch } from '@/router/searchParams';
import { type AnyRoute, type AnyRouter, createHashHistory, createRouter } from '@tanstack/react-router';
import { useState } from 'react';

export function useNewRouter({ routeTree = rootRouteTree, authentication }: {
	routeTree?: typeof rootRouteTree;
	authentication?: Record<EntityIds, AuthenticatedConnection>;
}) {
	// The router (and its hash history) must be created exactly once. Every
	// `createHashHistory()` call monkey-patches window.history.pushState/replaceState and can
	// synchronously notify the previous router's history subscriber mid-render, which React
	// reports as "Cannot update a component (Transitioner) while rendering a different
	// component (AppRouted)". `authentication` is only the INITIAL context here — updates flow
	// through the RouterProvider `context` prop and `router.invalidate()` (see AppRouted).
	const [router] = useState(() => {
		const created = createRouter({
			routeTree,
			history: createHashHistory(),
			defaultNotFoundComponent: NotFoundComponent,
			defaultErrorComponent: ErrorComponent,
			defaultPreload: browserIsTouchBased() ? false : 'intent',
			trailingSlash: 'never',
			parseSearch,
			stringifySearch,
			// Since we're using React Query, we don't want loader calls to ever be stale
			// This will ensure that the loader is always called when the route is preloaded or visited
			defaultPreloadStaleTime: 0,
			scrollRestoration: true,
			context: {
				queryClient,
				authentication: authentication || {},
			},
		});
		loadPageCodeOnNavigate(created);
		// Production only: in development and tests every page is transformed on demand.
		if (import.meta.env.PROD) {
			const stop = created.subscribe('onRendered', () => {
				stop();
				void loadLazyPagesInBackground(appIsLoading);
			});
		}
		return created;
	});
	return router;
}

/** What the first screen, and then the open page, still waits for. It shares the connection with a background load. */
export function appIsLoading(): boolean {
	return authStore.getConnectionById(OverallAppSignIn).isLoading
		// A failing query counts as fetching through all of its retries, so only a first attempt is waited for.
		|| queryClient.isFetching({ predicate: ({ state }) => state.fetchFailureCount === 0 }) > 0
		|| [...document.images].some((image) => !image.complete && image.loading !== 'lazy');
}

/**
 * Fetches a page's code as soon as its address is opened, and recovers when a deploy has replaced it. On its own the
 * router asks only after every `beforeLoad` has answered, which puts the code behind organization and cluster requests.
 */
export function loadPageCodeOnNavigate(router: AnyRouter) {
	return router.subscribe('onBeforeNavigate', ({ toLocation }) => {
		const [matchedRoutes] = router.getMatchedRoutes(toLocation.pathname);
		for (const route of matchedRoutes) {
			void loadPageCode(router, route, toLocation.pathname);
		}
	});
}

async function loadPageCode(router: AnyRouter, route: AnyRoute, pathname: string) {
	try {
		await router.loadRouteChunk(route);
	} catch {
		// The router loads the same chunk itself, and shows its failure.
	}
	// The router drops `preload` once a component's code is in, and swallows the failure when it isn't.
	const failed = !!route.options.component?.preload;
	if (failed && router.latestLocation.pathname === pathname) {
		reportPossibleStaleDeploy();
	}
}
