/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({
	getInstanceUserInfo: () => new Promise(() => undefined),
}));
vi.mock('@/integrations/api/instance/status/getRegistrationInfo', () => ({
	getRegistrationInfoQueryOptions: () => ({
		queryKey: ['registration-info'],
		queryFn: () => new Promise(() => undefined),
	}),
}));

import { authStore } from '@/features/auth/store/authStore';
import { registrationInfoLoader } from '@/features/instance/registrationInfoLoader';
import type { LocalUser } from '@/integrations/api/api.patch';
import { queryClient as appQueryClient } from '@/react-query/queryClient';
import { removeEntityQueries } from '@/react-query/removeEntityQueries';
import { isClaimedByRoute } from '@/react-query/routeQueryClaims';
import { isCancelledError, QueryCache, QueryClient } from '@tanstack/react-query';
import {
	createMemoryHistory,
	createRootRouteWithContext,
	createRoute,
	createRouter,
	redirect,
} from '@tanstack/react-router';
import { ensureRouteQueryData } from './ensureRouteQueryData';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function outcome(promise: Promise<unknown>) {
	return Promise.race([
		promise.then(() => 'resolved', (error: unknown) => error),
		flush().then(() => 'pending'),
	]);
}

let queryClient: QueryClient;

function routeLoad({ preload = false, abortController = new AbortController() } = {}) {
	return { context: { queryClient }, abortController, preload };
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function claimed(queryHash = '["k"]') {
	const query = queryClient.getQueryCache().get(queryHash);
	return query !== undefined && isClaimedByRoute(query);
}

beforeEach(() => {
	localStorage.clear();
	queryClient = new QueryClient();
});

describe('ensureRouteQueryData', () => {
	it('leaves a load whose data a sign-out cancelled for the router to abandon', async () => {
		const load = ensureRouteQueryData(routeLoad(), {
			queryKey: ['k'],
			queryFn: () => new Promise(() => undefined),
		});

		authStore.signOutAllLocally();
		queryClient.getQueryCache().clear();

		await expect(outcome(load)).resolves.toBe('pending');
	});

	it("leaves a load whose read an entity's sign-out dropped for the router to abandon (#1993)", async () => {
		const load = ensureRouteQueryData(routeLoad(), {
			queryKey: ['registration_info', 'clu-gone'],
			queryFn: () => new Promise(() => undefined),
		});

		authStore.signOutLocally('clu-gone');
		// The store sweeps the app's client; this test's client stands in for it.
		removeEntityQueries(queryClient, 'clu-gone');

		await expect(outcome(load)).resolves.toBe('pending');
	});

	describe("an entity's first sign-in during the load (#2213)", () => {
		const signIn = (id: string) =>
			authStore.setUserForIdAndKey(id, `https://${id}.example.com:9925/`, { username: 'u' } as LocalUser);

		beforeEach(() => {
			// The sign-in sweeps the app's client, so the load has to read through it.
			queryClient = appQueryClient;
			return () => appQueryClient.clear();
		});

		it('leaves a load whose read the sign-in dropped for the router to run again', async () => {
			const fetchData = vi.fn(() => new Promise<string>(() => undefined));
			const load = ensureRouteQueryData(routeLoad(), {
				queryKey: ['registration_info', 'clu-signing-in'],
				queryFn: fetchData,
			});
			await flush();

			signIn('clu-signing-in');

			await expect(outcome(load)).resolves.toBe('pending');
			expect(fetchData).toHaveBeenCalledTimes(1);
		});

		it("rethrows a cancellation when only an entity its key doesn't name signed in", async () => {
			const load = ensureRouteQueryData(routeLoad(), {
				queryKey: ['registration_info', 'clu-not-signing-in'],
				queryFn: () => new Promise(() => undefined),
			});
			await flush();

			signIn('clu-elsewhere-signing-in');
			queryClient.getQueryCache().clear();

			expect(isCancelledError(await outcome(load))).toBe(true);
		});

		it('rethrows a cancellation when the entity it names already had a user, so its sign-in swept nothing', async () => {
			signIn('clu-signed-in');
			const load = ensureRouteQueryData(routeLoad(), {
				queryKey: ['registration_info', 'clu-signed-in'],
				queryFn: () => new Promise(() => undefined),
			});
			await flush();

			signIn('clu-signed-in');
			queryClient.getQueryCache().clear();

			expect(isCancelledError(await outcome(load))).toBe(true);
		});

		it('rethrows a real failure even after a first sign-in', async () => {
			const failure = new Error('Request failed with status code 500');
			const load = ensureRouteQueryData(routeLoad(), {
				queryKey: ['registration_info', 'clu-failing'],
				queryFn: () => Promise.reject(failure),
				retry: false,
				// Out of the sweep's reach, so the failure is what reaches the catch.
				meta: { keptOnEntitySignOut: true },
			});

			signIn('clu-failing');

			await expect(outcome(load)).resolves.toBe(failure);
		});

		it('leaves the load for the router when its sign-in lands on a user a check had blanked', async () => {
			signIn('clu-rechecked');
			const load = ensureRouteQueryData(routeLoad(), {
				queryKey: ['registration_info', 'clu-rechecked'],
				queryFn: () => new Promise(() => undefined),
			});
			await flush();

			void authStore.reloadUser('clu-rechecked');
			signIn('clu-rechecked');

			await expect(outcome(load)).resolves.toBe('pending');
		});

		describe('through the router, which AppRouted invalidates on the sign-in', () => {
			function routerAt(path: string, id: string) {
				const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()();
				const dataRoute = createRoute({
					getParentRoute: () => rootRoute,
					path: 'data',
					loader: (opts) => {
						// Like `registrationInfoLoader`, which builds the instance client its read closes over per run.
						const builtSignedIn = authStore.getSignInRevision(id) > 0;
						return ensureRouteQueryData(opts, {
							queryKey: ['registration_info', id],
							queryFn: () => builtSignedIn ? Promise.resolve('signed-in read') : new Promise<string>(() => undefined),
						});
					},
				});
				const otherRoute = createRoute({ getParentRoute: () => rootRoute, path: 'other' });
				return createRouter({
					routeTree: rootRoute.addChildren([dataRoute, otherRoute]),
					history: createMemoryHistory({ initialEntries: [path] }),
					context: { queryClient },
				});
			}

			function erroredMatches(router: ReturnType<typeof routerAt>) {
				return router.state.matches.filter((match) => match.status === 'error');
			}

			it('renders the read it runs again after the sign-in, and never an error', async () => {
				const router = routerAt('/data', 'clu-route');
				void router.load();
				await flush();

				signIn('clu-route');
				await flush();
				expect(erroredMatches(router)).toEqual([]);

				await expect(outcome(router.invalidate())).resolves.toBe('resolved');
				expect(router.state.matches.at(-1)?.loaderData).toBe('signed-in read');
				expect(erroredMatches(router)).toEqual([]);
			});

			it('runs a hovered preload the sign-in swept again when its link is clicked', async () => {
				const router = routerAt('/other', 'clu-preloaded');
				await router.load();
				void router.preloadRoute({ to: '/data' });
				await flush();

				signIn('clu-preloaded');
				await flush();
				await router.invalidate();

				await expect(outcome(router.navigate({ to: '/data' }))).resolves.toBe('resolved');
				expect(router.state.matches.at(-1)?.loaderData).toBe('signed-in read');
			});

			it('lands a click that adopted the swept preload once the invalidation runs', async () => {
				const router = routerAt('/other', 'clu-clicked');
				await router.load();
				void router.preloadRoute({ to: '/data' });
				await flush();

				signIn('clu-clicked');
				void router.navigate({ to: '/data' });
				await flush();
				await router.invalidate();

				await vi.waitFor(() => expect(router.state.matches.at(-1)?.loaderData).toBe('signed-in read'));
				expect(router.state.location.pathname).toBe('/data');
				expect(erroredMatches(router)).toEqual([]);
			});
		});
	});

	it("rethrows a cancellation when only an entity its key doesn't name signed out", async () => {
		const load = ensureRouteQueryData(routeLoad(), {
			queryKey: ['registration_info', 'clu-here'],
			queryFn: () => new Promise(() => undefined),
		});

		authStore.signOutLocally('clu-elsewhere');
		queryClient.getQueryCache().clear();

		expect(isCancelledError(await outcome(load))).toBe(true);
	});

	it('rethrows a cancellation no sign-out caused', async () => {
		const load = ensureRouteQueryData(routeLoad(), {
			queryKey: ['k'],
			queryFn: () => new Promise(() => undefined),
		});

		queryClient.getQueryCache().clear();

		expect(isCancelledError(await outcome(load))).toBe(true);
	});

	it('rethrows a real failure even after a sign-out', async () => {
		const failure = new Error('Request failed with status code 403');
		const load = ensureRouteQueryData(routeLoad(), {
			queryKey: ['k'],
			queryFn: () => Promise.reject(failure),
			retry: false,
		});

		authStore.signOutAllLocally();

		await expect(outcome(load)).resolves.toBe(failure);
	});

	it('claims the query it reads while the route awaits it, and only then', async () => {
		const read = deferred<string>();
		const load = ensureRouteQueryData(routeLoad(), { queryKey: ['k'], queryFn: () => read.promise });

		expect(claimed()).toBe(true);
		read.resolve('data');
		await expect(load).resolves.toBe('data');
		expect(claimed()).toBe(false);
	});

	it('is still claiming when the query cache reports the failure, and lets go after', async () => {
		const claimedWhenReported: boolean[] = [];
		queryClient = new QueryClient({
			queryCache: new QueryCache({ onError: (_error, query) => claimedWhenReported.push(isClaimedByRoute(query)) }),
		});
		const failure = new Error('Request failed with status code 500');

		await expect(
			ensureRouteQueryData(routeLoad(), { queryKey: ['k'], queryFn: () => Promise.reject(failure), retry: false }),
		).rejects.toBe(failure);

		expect(claimedWhenReported).toEqual([true]);
		expect(claimed()).toBe(false);
	});

	it('claims the same query object ensureQueryData reads under a custom key hash', async () => {
		const read = deferred<string>();
		const load = ensureRouteQueryData(routeLoad(), {
			queryKey: ['k'],
			queryKeyHashFn: (queryKey) => `custom:${JSON.stringify(queryKey)}`,
			queryFn: () => read.promise,
		});

		expect(claimed('custom:["k"]')).toBe(true);
		read.resolve('data');
		await load;
	});

	it('lets go as soon as the router abandons the load', () => {
		const abortController = new AbortController();
		void ensureRouteQueryData(routeLoad({ abortController }), {
			queryKey: ['k'],
			queryFn: () => new Promise(() => undefined),
		});

		abortController.abort();

		expect(claimed()).toBe(false);
	});

	it('does not claim for a preload, which renders nothing', () => {
		void ensureRouteQueryData(routeLoad({ preload: true }), {
			queryKey: ['k'],
			queryFn: () => new Promise(() => undefined),
		});

		expect(claimed()).toBe(false);
	});

	it('does not claim a read the cache answers, which cannot fail into the route', async () => {
		queryClient.setQueryData(['k'], 'cached');
		const load = ensureRouteQueryData(routeLoad(), { queryKey: ['k'], queryFn: () => new Promise(() => undefined) });

		expect(claimed()).toBe(false);
		await expect(load).resolves.toBe('cached');
	});

	it('does not leave a router loader stuck on the abandoned load after signing back in', async () => {
		const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient; signedIn: boolean }>()();
		const guarded = createRoute({
			getParentRoute: () => rootRoute,
			id: 'guarded',
			beforeLoad: ({ context }) => {
				if (!context.signedIn) {
					throw redirect({ to: '/sign-in' });
				}
			},
		});
		const dataRoute = createRoute({
			getParentRoute: () => guarded,
			path: 'data',
			loader: (opts) => ensureRouteQueryData(opts, { queryKey: ['data'], queryFn: fetchData }),
		});
		const signInRoute = createRoute({ getParentRoute: () => rootRoute, path: 'sign-in' });
		const fetchData = vi.fn<() => Promise<string>>()
			.mockReturnValueOnce(new Promise(() => undefined))
			.mockResolvedValueOnce('fresh');
		const router = createRouter({
			routeTree: rootRoute.addChildren([guarded.addChildren([dataRoute]), signInRoute]),
			history: createMemoryHistory({ initialEntries: ['/data'] }),
			context: { queryClient, signedIn: true },
		});
		void router.load();
		await flush();

		authStore.signOutAllLocally();
		queryClient.getQueryCache().clear();
		router.update({ ...router.options, context: { queryClient, signedIn: false } });
		await router.invalidate();
		expect(router.state.location.pathname).toBe('/sign-in');

		router.update({ ...router.options, context: { queryClient, signedIn: true } });
		await expect(outcome(router.navigate({ to: '/data' }))).resolves.toBe('resolved');
		expect(router.state.location.pathname).toBe('/data');
		expect(router.state.matches.at(-1)?.loaderData).toBe('fresh');
	});

	it('backs the instance routes’ registration-info loader', async () => {
		const load = registrationInfoLoader({
			...routeLoad(),
			params: { organizationId: 'org-a', clusterId: 'clu-a', instanceId: 'ins-a' },
		});
		expect(claimed('["registration-info"]')).toBe(true);

		authStore.signOutAllLocally();
		queryClient.getQueryCache().clear();

		await expect(outcome(load)).resolves.toBe('pending');
	});
});
