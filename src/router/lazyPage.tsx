import { Loading } from '@/components/Loading';
import { withoutStaleDeployReload } from '@/lib/installStaleDeployReload';
import { lazyRouteComponent } from '@tanstack/react-router';

const lazyPages: (() => Promise<unknown>)[] = [];

function PageLoading() {
	return <Loading className="flex flex-col items-center justify-center py-24" />;
}

/**
 * Route options for a page whose code is left out of the first download. Spread the result into `createRoute`. The
 * page being left stays up while the code loads, then `PageLoading` replaces it once that has taken a second.
 *
 * Routes that open the same page must share one result: each call makes its own component, and moving between two
 * of them would remount the page and lose its state.
 */
export function lazyPage<T extends Record<string, any>, K extends keyof T>(
	importer: () => Promise<T>,
	exportName: K,
) {
	// Hovering a link loads its page too, and must not reload Studio under whoever is typing in it.
	const load = () => withoutStaleDeployReload(importer);
	lazyPages.push(load);
	return { component: lazyRouteComponent(load, exportName), pendingComponent: PageLoading };
}

/**
 * Loads every lazy page's code, one page at a time, so the next click doesn't wait for it. Each page gives way while
 * `appIsLoading`. Stops at the first failure: opening a page tries again.
 */
export async function loadLazyPagesInBackground(
	appIsLoading: () => boolean,
	pages: readonly (() => Promise<unknown>)[] = lazyPages,
): Promise<void> {
	for (const load of pages) {
		do {
			await new Promise((resolve) => setTimeout(resolve, 100));
		} while (appIsLoading());
		try {
			await load();
		} catch {
			return;
		}
	}
}
