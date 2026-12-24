import { Loading } from '@/components/Loading';
import { withoutStaleDeployReload } from '@/lib/installStaleDeployReload';
import { lazyRouteComponent } from '@tanstack/react-router';

interface PreloadableComponent {
	/** Fetches the page's code. The router clears it once the code has arrived. */
	preload?: () => Promise<unknown> | undefined;
}

const lazyPages: PreloadableComponent[] = [];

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
	const component = lazyRouteComponent(importer, exportName);
	lazyPages.push(component);
	return { component, pendingComponent: PageLoading };
}

/**
 * Fetches the code of every lazy page in the background, one page at a time, so the next click doesn't wait for it.
 * Waits for the first screen's images, which would otherwise share the connection with it. Stops at the first page
 * that can't be fetched: opening a page tries again.
 */
export async function loadLazyPagesInBackground(pages: readonly PreloadableComponent[] = lazyPages): Promise<void> {
	await Promise.allSettled([...document.images].map((image) => image.decode()));
	for (const page of pages) {
		await browserIsIdle();
		await withoutStaleDeployReload(async () => page.preload?.());
		if (page.preload) {
			return;
		}
	}
}

function browserIsIdle(): Promise<void> {
	return new Promise((resolve) => {
		// Safari has no requestIdleCallback.
		if (typeof requestIdleCallback === 'function') {
			requestIdleCallback(() => resolve());
		} else {
			setTimeout(resolve, 200);
		}
	});
}
