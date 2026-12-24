/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://fabric.harper.fast/" }
 */
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIDocs } from './APIDocs';

const { instance, onConfigUpdate, page } = vi.hoisted(() => ({
	instance: { version: '5.4.6', http: undefined as unknown, operationsApi: undefined as unknown },
	onConfigUpdate: vi.fn(),
	page: { params: {} },
}));
const INSTANCE_PAGE = { clusterId: 'clu-1', instanceId: 'ins-1' };
const CLUSTER_PAGE = { clusterId: 'clu-1' };

vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...await importOriginal<typeof import('@tanstack/react-router')>(),
	useParams: () => page.params,
}));
vi.mock('@/config/useInstanceClient', () => {
	const params = {
		entityType: 'instance',
		entityId: 'ins-1',
		instanceClient: {
			defaults: { baseURL: 'https://ins-1.example.com:9925/' },
			get: async () => ({ data: { openapi: '3.0.3', paths: {} } }),
			post: async (_url: string, { operation }: { operation: string }) => ({
				data: operation === 'get_configuration'
					? { http: instance.http, operationsApi: instance.operationsApi }
					: { version: instance.version },
			}),
		},
	};
	return { useInstanceClientIdParams: () => params };
});
vi.mock('@/config/useEntityRestURL', () => ({ useEntityRestURL: () => 'https://ins-1.example.com' }));
vi.mock('@/hooks/useRollingConfigUpdate', () => ({
	useRollingConfigUpdate: () => ({ onConfigUpdate, isPending: false }),
}));
vi.mock('@/features/instance/apis/explorer/ApiExplorer', () => ({ ApiExplorer: () => <p>API explorer</p> }));

const STUDIO = 'https://fabric.harper.fast';
const SHOP = 'https://shop.example.com';
const WILDCARD = 'https://*.harper.fast';

// Harper's defaults for the operations API.
const OPERATIONS_NETWORK = { cors: true, corsAccessList: ['*'] };

async function openAPIs(
	http: unknown,
	version = '5.4.6',
	operationsNetwork: unknown = OPERATIONS_NETWORK,
	members: { version: string; status?: string }[] = [],
) {
	Object.assign(instance, { http, version, operationsApi: { network: operationsNetwork } });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(getClusterInfoQueryOptions('clu-1').queryKey, { id: 'clu-1', instances: members } as Cluster);
	render(
		<QueryClientProvider client={client}>
			<APIDocs />
		</QueryClientProvider>,
	);
	await screen.findByText('API explorer');
}

const enableButton = () => screen.queryByRole('button', { name: `Enable CORS for ${STUDIO}` });

beforeEach(() => {
	page.params = INSTANCE_PAGE;
});

afterEach(() => {
	cleanup();
	onConfigUpdate.mockReset();
});

describe('Enable CORS', () => {
	it.each([
		{
			name: "Harper's default list",
			http: { cors: false, corsAccessList: [null] },
			saved: { http_cors: true, http_corsAccessList: [STUDIO] },
		},
		{ name: 'no list', http: { cors: false }, saved: { http_cors: true, http_corsAccessList: [STUDIO] } },
		{ name: 'no CORS settings', http: {}, saved: { http_cors: true, http_corsAccessList: [STUDIO] } },
		{
			name: 'a list of real origins',
			http: { cors: false, corsAccessList: [SHOP] },
			saved: { http_cors: true, http_corsAccessList: [SHOP, STUDIO] },
		},
		{
			name: 'a list of real origins, with CORS on',
			http: { cors: true, corsAccessList: [SHOP] },
			saved: { http_corsAccessList: [SHOP, STUDIO] },
		},
		{
			name: 'a real origin after a null',
			http: { cors: true, corsAccessList: [null, SHOP] },
			saved: { http_corsAccessList: [SHOP, STUDIO] },
		},
		{
			name: 'Studio after a null',
			http: { cors: false, corsAccessList: [null, STUDIO] },
			saved: { http_cors: true, http_corsAccessList: [STUDIO] },
		},
		{
			name: "the 'null' origin a sandboxed page sends",
			http: { cors: true, corsAccessList: ['null'] },
			saved: { http_corsAccessList: ['null', STUDIO] },
		},
		{ name: 'every origin', http: { cors: false, corsAccessList: ['*'] }, saved: { http_cors: true } },
		{
			name: 'every origin after a null',
			http: { cors: false, corsAccessList: [null, SHOP, '*'] },
			saved: { http_cors: true },
		},
		{
			name: 'an empty entry',
			http: { cors: true, corsAccessList: ['', SHOP] },
			saved: { http_corsAccessList: [SHOP, STUDIO] },
		},
		{
			name: 'a wildcard that covers Studio',
			http: { cors: false, corsAccessList: [WILDCARD] },
			saved: { http_cors: true },
		},
		{
			name: 'a wildcard Harper does not match before 5.4',
			http: { cors: true, corsAccessList: [WILDCARD] },
			version: '5.3.7',
			saved: { http_corsAccessList: [WILDCARD, STUDIO] },
		},
		{
			name: 'a plain string in an edited file',
			http: { cors: true, corsAccessList: SHOP },
			saved: { http_corsAccessList: [SHOP, STUDIO] },
		},
		{
			name: 'a plain string that names Studio',
			http: { cors: false, corsAccessList: STUDIO },
			saved: { http_cors: true, http_corsAccessList: [STUDIO] },
		},
	])('saves only real origins and Studio over $name', async ({ http, version, saved }) => {
		await openAPIs(http, version);
		fireEvent.click(enableButton()!);
		expect(onConfigUpdate).toHaveBeenCalledExactlyOnceWith(saved);
	});

	it.each([
		{ name: 'names it', corsAccessList: [SHOP, STUDIO] },
		{ name: 'names it after a null', corsAccessList: [null, STUDIO] },
		{ name: 'allows every origin', corsAccessList: ['*'] },
		{ name: 'has a wildcard that covers it', corsAccessList: [WILDCARD] },
	])('is not offered when the list allows Studio: $name', async ({ corsAccessList }) => {
		await openAPIs({ cors: true, corsAccessList });
		expect(enableButton()).toBeNull();
		expect(screen.queryByText(/CORS Disabled/)).toBeNull();
	});

	it.each([
		{ name: 'an older member', params: CLUSTER_PAGE, older: { version: '5.3.7' }, offered: true },
		{ name: 'no older member', params: CLUSTER_PAGE, older: { version: '5.4.0' }, offered: false },
		{
			name: 'an older one removed',
			params: CLUSTER_PAGE,
			older: { version: '5.3.7', status: 'REMOVED' },
			offered: false,
		},
		{ name: "one instance's own page", params: INSTANCE_PAGE, older: { version: '5.3.7' }, offered: false },
	])('is offered over a wildcard when a cluster has $name: $offered', async ({ params, older, offered }) => {
		page.params = params;
		await openAPIs({ cors: true, corsAccessList: [WILDCARD] }, '5.4.6', undefined, [{ version: '5.4.6' }, older]);
		expect(enableButton() !== null).toBe(offered);
	});

	it('is not offered when the configuration has no HTTP section to read', async () => {
		await openAPIs(undefined);
		expect(enableButton()).toBeNull();
	});
});

describe('the note on what the button limits', () => {
	const OPEN = { cors: true, corsAccessList: [null] };
	const FOLLOWS_HTTP = { port: 9925 };
	const FASTIFY = 'any Fastify routes in its apps';
	const OPERATIONS = 'its operations API (from the next full restart)';
	const limited = () =>
		screen.queryByText(/The button below also limits/)?.textContent
			.match(/also limits (.*) to Studio and the origins already on the CORS access list/)?.[1];

	it.each([
		{ name: "Harper's default list", http: OPEN },
		{ name: 'an empty list', http: { cors: true, corsAccessList: [] } },
		{ name: 'no list', http: { cors: true } },
		{ name: 'a real origin after a null', http: { cors: true, corsAccessList: [null, SHOP] } },
	])('names Fastify routes that answer every origin today: $name', async ({ http }) => {
		await openAPIs(http);
		expect(enableButton()).not.toBeNull();
		expect(limited()).toBe(FASTIFY);
	});

	it.each([
		{ name: 'CORS is off', http: { cors: false, corsAccessList: [null] } },
		{ name: 'the list already limits them', http: { cors: true, corsAccessList: [SHOP] } },
		{
			name: 'the list still allows every origin',
			http: { cors: false, corsAccessList: ['*'] },
			network: { cors: true },
		},
	])('is absent when $name', async ({ http, network }) => {
		await openAPIs(http, '5.4.6', network);
		expect(enableButton()).not.toBeNull();
		expect(limited()).toBeUndefined();
	});

	it.each([
		{ name: 'follows the HTTP list', http: OPEN, network: FOLLOWS_HTTP, named: `${FASTIFY} and ${OPERATIONS}` },
		{
			name: 'follows the HTTP list with CORS of its own',
			http: { cors: false, corsAccessList: [null] },
			network: { cors: true },
			named: OPERATIONS,
		},
		{
			name: 'follows an HTTP list that names Studio after a null',
			http: { cors: false, corsAccessList: [null, STUDIO] },
			network: { cors: true },
			named: OPERATIONS,
		},
		{ name: 'has CORS off', http: OPEN, network: { cors: false }, named: FASTIFY },
	])('names the operations API when it $name: $named', async ({ http, network, named }) => {
		await openAPIs(http, '5.4.6', network);
		expect(limited()).toBe(named);
	});

	it.each([
		{ version: '5.3.7', said: true },
		{ version: '5.4.0-alpha.1', said: false },
	])('says that wildcard origins do not count on Harper $version: $said', async ({ version, said }) => {
		await openAPIs({ cors: true, corsAccessList: [null, 'https://*.example.com'] }, version);
		expect(limited()).toBe(FASTIFY);
		expect(screen.queryByText(/Harper ignores wildcard origins/) !== null).toBe(said);
	});
});
