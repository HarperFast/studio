/** @vitest-environment jsdom */
import { OrganizationsIndex } from '@/features/organizations/index';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));

afterEach(() => {
	cleanup();
	get.mockReset();
});

it.each([
	{ from: 'a page', wrapInSuspense: false },
	{ from: 'a page with its own loading boundary', wrapInSuspense: true },
])('replaces $from, and nothing else, while it reads who you are', async ({ wrapInSuspense }) => {
	get.mockReturnValue(new Promise(() => undefined));
	const root = createRootRoute({
		component: () => (
			<>
				<p>Header</p>
				<Outlet />
			</>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: '/', component: OrganizationsIndex }),
			createRoute({
				getParentRoute: () => root,
				path: '/elsewhere',
				component: () => <p>Where you were</p>,
				wrapInSuspense,
			}),
		]),
		history: createMemoryHistory({ initialEntries: ['/elsewhere'] }),
	});
	render(
		<QueryClientProvider client={new QueryClient()}>
			<RouterProvider router={router as never} />
		</QueryClientProvider>,
	);
	await screen.findByText('Where you were');

	void router.navigate({ to: '/' });
	await waitFor(() => expect(get).toHaveBeenCalledWith('/User/current', undefined));

	await waitFor(() => expect(screen.queryByText('Where you were')).toBeNull());
	expect(getComputedStyle(screen.getByText('Header')).display).not.toBe('none');
});
