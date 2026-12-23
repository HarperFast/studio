/** @vitest-environment jsdom */
import {
	useApplicationExtensionPages,
	useStudioConfiguration,
	useVisibleExtensionPages,
} from '@/features/instance/extensions/useStudioExtensions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const harper = vi.hoisted(() => {
	const state = {
		signedIn: true,
		registration: (): Promise<unknown> => Promise.resolve({ version: '5.4.0' }),
		pages: [] as unknown[],
		// The instance client, answering each operation the hook sends.
		post: vi.fn(async (_path: string, body: { operation: string }) =>
			body.operation === 'registration_info'
				? { data: await state.registration() }
				: { data: { navigation: { logs: 'tucked' }, pages: state.pages } }
		),
	};
	return state;
});

vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ clusterId: 'clu-1' }) }));
vi.mock('@/hooks/useAuth', () => {
	const user = { username: 'admin', role: { permission: { super_user: true } } };
	return { useInstanceAuth: () => ({ user: harper.signedIn ? user : undefined }) };
});
vi.mock('@/config/useInstanceClient', () => {
	// One object, as the real hook memoizes it: it lands in query keys and dependency arrays.
	const params = { entityId: 'clu-1', instanceClient: { post: harper.post } };
	return { useInstanceClientIdParams: () => params, useInstanceClient: () => params.instanceClient };
});

afterEach(() => {
	harper.signedIn = true;
	harper.registration = () => Promise.resolve({ version: '5.4.0' });
	harper.pages = [];
	harper.post.mockClear();
});

function renderWithQueries<T>(hook: () => T) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(hook, { wrapper });
}

const renderConfiguration = () => renderWithQueries(() => useStudioConfiguration());

const sent = () => harper.post.mock.calls.map(([, body]) => (body as { operation: string }).operation);

function forbidden() {
	const config = { headers: new AxiosHeaders() };
	return new AxiosError('forbidden', AxiosError.ERR_BAD_REQUEST, config, undefined, {
		status: 403,
		statusText: '',
		headers: {},
		config,
		data: { error: 'not authorized' },
	});
}

describe('useStudioConfiguration', () => {
	it('never asks a Harper older than 5.4, and is not left pending', async () => {
		harper.registration = () => Promise.resolve({ version: '5.3.4' });
		const { result } = renderConfiguration();
		await waitFor(() => expect(result.current.isPending).toBe(false));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(sent()).toEqual(['registration_info']);
		expect(result.current.configuration).toEqual({ navigation: {}, pages: [], unavailable: true });
	});

	it.each(['5.4.0-0', '5.4.0-alpha.2', '5.4.0'])('asks %s, pending until it answers', async (version) => {
		harper.registration = () => Promise.resolve({ version });
		const { result } = renderConfiguration();
		expect(result.current.isPending).toBe(true);
		await waitFor(() => expect(result.current.isPending).toBe(false));
		expect(sent()).toEqual(['registration_info', 'get_studio_configuration']);
		expect(result.current.configuration.navigation).toEqual({ logs: 'tucked' });
	});

	it('asks as before when it cannot read the version', async () => {
		harper.registration = () => Promise.reject(forbidden());
		const { result } = renderConfiguration();
		await waitFor(() => expect(result.current.configuration.navigation).toEqual({ logs: 'tucked' }));
		expect(result.current.isPending).toBe(false);
		expect(sent()).toEqual(['registration_info', 'get_studio_configuration']);
	});

	it('stays pending while the version is still loading, asking nothing yet', async () => {
		let answer: (info: unknown) => void = () => {};
		harper.registration = () => new Promise((resolve) => (answer = resolve));
		const { result } = renderConfiguration();
		await waitFor(() => expect(sent()).toEqual(['registration_info']));
		expect(result.current.isPending).toBe(true);
		answer({ version: '5.4.0' });
		await waitFor(() => expect(sent()).toEqual(['registration_info', 'get_studio_configuration']));
		await waitFor(() => expect(result.current.isPending).toBe(false));
	});

	it('asks nothing, and is not pending, until the viewer is signed in', async () => {
		harper.signedIn = false;
		const { result } = renderConfiguration();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(result.current.isPending).toBe(false);
		expect(sent()).toEqual([]);
	});
});

describe('useVisibleExtensionPages', () => {
	const tab = (component: string, id: string, name: string) => ({ component, id, name, placement: 'tab' });

	it("groups tabs by component name, keeping each component's declared order", async () => {
		// Each component declares its tabs out of alphabetical order, and Harper lists `shipping` first.
		harper.pages = [
			tab('shipping', 'tracking', 'Tracking'),
			tab('shipping', 'carriers', 'Carriers'),
			tab('billing', 'invoices', 'Invoices'),
			tab('billing', 'disputes', 'Disputes'),
		];
		const { result } = renderWithQueries(() => useVisibleExtensionPages('tab'));
		await waitFor(() => expect(result.current).not.toEqual([]));
		expect(result.current.map((page) => page.name)).toEqual(['Invoices', 'Disputes', 'Tracking', 'Carriers']);
	});

	it("keeps an app's plugin tabs beside the app, ahead of a sibling app whose name sorts between them", async () => {
		const appTab = (application: string, component: string, id: string) => ({
			...tab(component, id, id),
			application,
		});
		// By component name alone, `shop-admin` sorts before `shop.cache`.
		harper.pages = [
			appTab('shop-admin', 'shop-admin', 'orders'),
			appTab('shop', 'shop.cache', 'purges'),
			appTab('shop', 'shop', 'catalog'),
			appTab('shop', 'shop.cache', 'hits'),
		];
		const { result } = renderWithQueries(() => useVisibleExtensionPages('tab'));
		await waitFor(() => expect(result.current).not.toEqual([]));
		expect(result.current.map((page) => page.key)).toEqual([
			'shop.catalog',
			'shop.cache.purges',
			'shop.cache.hits',
			'shop-admin.orders',
		]);
	});
});

describe('useApplicationExtensionPages', () => {
	const declared = (component: string, id: string, extra: Record<string, unknown> = {}) => ({
		component,
		id,
		name: id,
		placement: 'tab',
		...extra,
	});

	it("lists an app's own pages first, then each plugin's, in both placements, and no other app's", async () => {
		harper.pages = [
			declared('shop.redirector', 'rules', { application: 'shop', plugins: ['redirector'], placement: 'config' }),
			declared('shop-admin', 'orders', { application: 'shop-admin' }),
			declared('shop.cache', 'purges', { application: 'shop', plugins: ['cache'] }),
			declared('shop', 'catalog', { application: 'shop' }),
			declared('shop.cache', 'hits', { application: 'shop', plugins: ['cache'] }),
			declared('blog.cache', 'purges', { application: 'blog', plugins: ['cache'] }),
		];
		const { result } = renderWithQueries(() => useApplicationExtensionPages('shop'));
		await waitFor(() => expect(result.current).not.toEqual([]));
		expect(result.current.map((page) => page.key)).toEqual([
			'shop.catalog',
			'shop.cache.purges',
			'shop.cache.hits',
			'shop.redirector.rules',
		]);
	});

	it("reads a page without an application, from a Harper before plugin pages, as its component's", async () => {
		harper.pages = [declared('shop', 'catalog'), declared('shop.cache', 'hits')];
		const { result } = renderWithQueries(() => useApplicationExtensionPages('shop'));
		await waitFor(() => expect(result.current).not.toEqual([]));
		expect(result.current.map((page) => page.key)).toEqual(['shop.catalog']);
	});

	it("keeps a page the viewer's role can't open, judged so", async () => {
		harper.pages = [declared('shop', 'catalog', { application: 'shop', access: { operations: ['sql'] } })];
		const { result } = renderWithQueries(() => useApplicationExtensionPages('shop'));
		await waitFor(() => expect(result.current).not.toEqual([]));
		expect(result.current[0].verdict.allowed).toBe(false);
	});

	it('lists nothing when no app is open', async () => {
		harper.pages = [declared('shop', 'catalog', { application: 'shop' })];
		const { result } = renderWithQueries(() => ({
			none: useApplicationExtensionPages(undefined),
			shop: useApplicationExtensionPages('shop'),
		}));
		await waitFor(() => expect(result.current.shop).not.toEqual([]));
		expect(result.current.none).toEqual([]);
	});
});

describe('the dev prototype', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.doUnmock('@/features/instance/extensions/prototype/demoDataSource');
		vi.doUnmock('@/features/instance/extensions/prototype/demoExtensions');
		vi.doUnmock('@/features/instance/extensions/prototype/prototypeState');
	});

	// A fresh copy of the hooks, evaluated as the given build would: the prototype is chosen at module load.
	async function prototypeModulesLoadedWhen(dev: boolean) {
		const loaded: string[] = [];
		const recordLoad = (name: string) => (importOriginal: () => Promise<unknown>) => {
			loaded.push(name);
			return importOriginal();
		};
		vi.stubEnv('DEV', dev);
		vi.resetModules();
		vi.doMock('@/features/instance/extensions/prototype/demoDataSource', recordLoad('data'));
		vi.doMock('@/features/instance/extensions/prototype/demoExtensions', recordLoad('extensions'));
		vi.doMock('@/features/instance/extensions/prototype/prototypeState', recordLoad('state'));
		await import('@/features/instance/extensions/useStudioExtensions');
		return loaded.sort();
	}

	it('loads on the dev server', async () => {
		expect(await prototypeModulesLoadedWhen(true)).toEqual(['data', 'extensions', 'state']);
	});

	it('stays out of a production build', async () => {
		expect(await prototypeModulesLoadedWhen(false)).toEqual([]);
	});
});
