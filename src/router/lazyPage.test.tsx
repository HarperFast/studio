/**
 * @vitest-environment jsdom
 */
import { installStaleDeployReload } from '@/lib/installStaleDeployReload';
import { queryClient } from '@/react-query/queryClient';
import { lazyPage, loadLazyPagesInBackground } from '@/router/lazyPage';
import { appIsLoading, loadPageCodeOnNavigate } from '@/router/useNewRouter';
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
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('loads the pages one at a time, giving way while the app is loading', async () => {
		let appIsLoading = true;
		const first = deferred<void>();
		const loadFirst = vi.fn(() => first.promise);
		const loadSecond = vi.fn(async () => undefined);
		void loadLazyPagesInBackground(() => appIsLoading, [loadFirst, loadSecond]);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(loadFirst).not.toHaveBeenCalled();

		appIsLoading = false;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(loadFirst).toHaveBeenCalledTimes(1);
		expect(loadSecond).not.toHaveBeenCalled();

		appIsLoading = true;
		first.resolve();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(loadSecond).not.toHaveBeenCalled();

		appIsLoading = false;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(loadSecond).toHaveBeenCalledTimes(1);
	});

	it('stops at a page it cannot load', async () => {
		const loadSecond = vi.fn(async () => undefined);
		void loadLazyPagesInBackground(() => false, [() => Promise.reject(new Error('offline')), loadSecond]);
		await vi.advanceTimersByTimeAsync(5_000);

		expect(loadSecond).not.toHaveBeenCalled();
	});
});

describe('appIsLoading', () => {
	afterEach(() => queryClient.clear());

	it('waits for a query, but not through the retries of one that is failing', async () => {
		const answer = deferred<string>();
		expect(appIsLoading()).toBe(false);
		void queryClient.fetchQuery({ queryKey: ['page data'], queryFn: () => answer.promise });
		expect(appIsLoading()).toBe(true);
		answer.resolve('data');
		await vi.waitFor(() => expect(appIsLoading()).toBe(false));

		const failing = vi.fn(() => Promise.reject(new Error('down')));
		queryClient.fetchQuery({ queryKey: ['failing'], queryFn: failing, retry: 3, retryDelay: 60_000 })
			.catch(() => undefined);
		await vi.waitFor(() => expect(failing).toHaveBeenCalled());
		await vi.waitFor(() => expect(queryClient.isFetching()).toBe(1));
		await vi.waitFor(() => expect(appIsLoading()).toBe(false));
	});
});

describe('a page whose code a deploy has replaced', () => {
	const reload = vi.fn();

	beforeEach(() => {
		sessionStorage.clear();
		reload.mockClear();
		installStaleDeployReload(reload);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => vi.restoreAllMocks());

	/** What Vite's build does around a dynamic import that fails: its own CSS counts too. */
	async function importReplacedPage(): Promise<never> {
		const payload = new Error('Unable to preload CSS for /assets/report-old.css');
		window.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload }));
		throw payload;
	}

	it('leaves Studio alone when the page opens, or the visitor has moved on before it fails', async () => {
		const code = deferred<{ Report: typeof Report }>();
		const gone = deferred<void>();
		const root = createRootRoute({ component: Outlet });
		const router = createRouter({
			routeTree: root.addChildren([
				createRoute({ getParentRoute: () => root, path: '/', component: Plain }),
				createRoute({ getParentRoute: () => root, path: '/report', ...lazyPage(() => code.promise, 'Report') }),
				createRoute({
					getParentRoute: () => root,
					path: '/gone',
					...lazyPage(() => gone.promise.then(importReplacedPage), 'Report' as never),
				}),
			]),
			history: createMemoryHistory({ initialEntries: ['/'] }),
		});
		loadPageCodeOnNavigate(router);
		render(<RouterProvider router={router as never} />);
		await screen.findByText('plain');

		act(() => void router.navigate({ to: '/gone' as never }));
		act(() => void router.navigate({ to: '/report' as never }));
		await act(async () => code.resolve({ Report }));
		await screen.findByText('report');
		await act(async () => gone.resolve());
		await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

		expect(reload).not.toHaveBeenCalled();
	});

	it('leaves Studio alone when only a hover asked for it, then reloads when it is opened', async () => {
		const importReport = vi.fn(importReplacedPage);
		const router = openHome({ importReport });
		await screen.findByText('home');

		await act(() => router.preloadRoute({ to: '/report' as never }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
		expect(importReport).toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();

		await act(() => router.navigate({ to: '/report' as never }));
		expect(reload).toHaveBeenCalledTimes(1);
	});
});
