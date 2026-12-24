/**
 * @vitest-environment jsdom
 */
import { installStaleDeployReload } from '@/lib/installStaleDeployReload';
import { lazyPage, loadLazyPagesInBackground } from '@/router/lazyPage';
import { loadPageCodeOnNavigate } from '@/router/useNewRouter';
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((settle, fail) => {
		resolve = settle;
		reject = fail;
	});
	return { promise, resolve, reject };
}

const Report = () => <p>report</p>;
const Plain = () => <p>plain</p>;

/** A home page, a lazy report behind a slow guard, and a plain page to click instead. */
function openHome({ importReport, guard = () => undefined }: {
	importReport: () => Promise<{ Report: typeof Report }>;
	guard?: () => unknown;
}) {
	const root = createRootRoute({ component: Outlet });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: '/', component: () => <p>home</p> }),
			createRoute({
				getParentRoute: () => root,
				path: '/report',
				beforeLoad: async () => {
					await guard();
				},
				pendingMs: 20,
				pendingMinMs: 0,
				...lazyPage(importReport, 'Report'),
			}),
			createRoute({ getParentRoute: () => root, path: '/plain', component: Plain }),
		]),
		history: createMemoryHistory({ initialEntries: ['/'] }),
	});
	loadPageCodeOnNavigate(router);
	render(<RouterProvider router={router as never} />);
	return router;
}

describe('lazyPage', () => {
	it('keeps the page being left until the code is slow to arrive, then says it is loading', async () => {
		const code = deferred<{ Report: typeof Report }>();
		const router = openHome({ importReport: () => code.promise });
		await screen.findByText('home');

		act(() => void router.navigate({ to: '/report' as never }));
		expect(screen.queryByText('home')).not.toBeNull();

		await screen.findByText('Loading...');
		await act(async () => code.resolve({ Report }));
		await screen.findByText('report');
	});

	it('follows a click made while another page is still loading', async () => {
		const code = deferred<{ Report: typeof Report }>();
		const router = openHome({ importReport: () => code.promise });
		await screen.findByText('home');

		act(() => void router.navigate({ to: '/report' as never }));
		await act(() => router.navigate({ to: '/plain' as never }));
		await screen.findByText('plain');

		await act(async () => code.resolve({ Report }));
		expect(screen.queryByText('report')).toBeNull();
		expect(screen.queryByText('plain')).not.toBeNull();
	});

	it("asks for a page's code without waiting for the route's guard", async () => {
		const answered = deferred<void>();
		const importReport = vi.fn(async () => ({ Report }));
		const router = openHome({ importReport, guard: () => answered.promise });
		await screen.findByText('home');

		act(() => void router.navigate({ to: '/report' as never }));
		await vi.waitFor(() => expect(importReport).toHaveBeenCalledTimes(1));
		expect(screen.queryByText('report')).toBeNull();

		await act(async () => answered.resolve());
		await screen.findByText('report');
		expect(importReport).toHaveBeenCalledTimes(1);
	});

	it('keeps a page mounted between two routes that share it', async () => {
		function Counter() {
			const [count, setCount] = useState(0);
			return <button type="button" onClick={() => setCount(count + 1)}>count {count}</button>;
		}
		const page = lazyPage(async () => ({ Counter }), 'Counter');
		const root = createRootRoute({ component: Outlet });
		const router = createRouter({
			routeTree: root.addChildren([
				createRoute({ getParentRoute: () => root, path: '/roles', ...page }),
				createRoute({ getParentRoute: () => root, path: '/roles/$roleId', ...page }),
			]),
			history: createMemoryHistory({ initialEntries: ['/roles'] }),
		});
		render(<RouterProvider router={router as never} />);
		const button = await screen.findByText('count 0');
		act(() => button.click());

		await act(() => router.navigate({ to: '/roles/admin' as never }));

		expect(screen.queryByText('count 1')).not.toBeNull();
	});
});

describe('loadLazyPagesInBackground', () => {
	const reload = vi.fn();

	beforeEach(() => {
		sessionStorage.clear();
		reload.mockClear();
		installStaleDeployReload(reload);
	});

	/** What Vite's build does around a dynamic import whose chunk is gone. */
	async function importMissingChunk(): Promise<never> {
		window.dispatchEvent(new Event('vite:preloadError'));
		throw new TypeError('Failed to fetch dynamically imported module: https://studio.test/assets/page.js');
	}

	it('fetches the pages one at a time', async () => {
		const first = deferred<{ Report: typeof Report }>();
		const importSecond = vi.fn(async () => ({ Plain }));
		const loading = loadLazyPagesInBackground([
			lazyPage(() => first.promise, 'Report').component,
			lazyPage(importSecond, 'Plain').component,
		]);
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(importSecond).not.toHaveBeenCalled();

		first.resolve({ Report });
		await loading;
		expect(importSecond).toHaveBeenCalledTimes(1);
	});

	it('stops at a page it cannot fetch, without reloading under the user', async () => {
		const importSecond = vi.fn(async () => ({ Plain }));

		await loadLazyPagesInBackground([
			lazyPage(importMissingChunk, 'Report' as never).component,
			lazyPage(importSecond, 'Plain').component,
		]);

		expect(reload).not.toHaveBeenCalled();
		expect(importSecond).not.toHaveBeenCalled();
	});

	it('still reloads when someone opens the page whose code is gone', async () => {
		const { component } = lazyPage(importMissingChunk, 'Report' as never);
		await loadLazyPagesInBackground([component]);

		await (component as { preload?: () => Promise<unknown> }).preload?.();

		expect(reload).toHaveBeenCalledTimes(1);
	});
});
