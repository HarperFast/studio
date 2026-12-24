/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://fabric.harper.fast/" }
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APIDocs } from './APIDocs';

const { instance, onConfigUpdate } = vi.hoisted(() => ({
	instance: { version: '5.4.6', http: undefined as unknown, operationsApi: undefined as unknown },
	onConfigUpdate: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...await importOriginal<typeof import('@tanstack/react-router')>(),
	useParams: () => ({ clusterId: 'clu-1', instanceId: 'ins-1' }),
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

// Harper's own defaults for the operations API.
const OPERATIONS_NETWORK = { cors: true, corsAccessList: [null] };

async function openAPIs(http: unknown, version = '5.4.6', operationsNetwork: unknown = OPERATIONS_NETWORK) {
	Object.assign(instance, { http, version, operationsApi: { network: operationsNetwork } });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<APIDocs />
		</QueryClientProvider>,
	);
	await screen.findByText('API explorer');
}

const enableButton = () => screen.queryByRole('button', { name: `Enable CORS for ${STUDIO}` });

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
	])('saves only real origins and Studio over $name', async ({ http, version, saved }) => {
		await openAPIs(http, version);
		fireEvent.click(enableButton()!);
		expect(onConfigUpdate).toHaveBeenCalledExactlyOnceWith(saved);
	});

	it.each([
		{ name: 'names it', corsAccessList: [SHOP, STUDIO] },
		{ name: 'allows every origin', corsAccessList: ['*'] },
		{ name: 'has a wildcard that covers it', corsAccessList: [WILDCARD] },
	])('is not offered when the list allows Studio: $name', async ({ corsAccessList }) => {
		await openAPIs({ cors: true, corsAccessList });
		expect(enableButton()).toBeNull();
	});

	it('is not offered when the configuration has no HTTP section to read', async () => {
		await openAPIs(undefined);
		expect(enableButton()).toBeNull();
	});
});

describe('the note on what the button narrows', () => {
	const OPEN = { cors: true, corsAccessList: [null] };
	const says = (text: RegExp) => screen.queryByText(text) !== null;
	const FASTIFY = /limits them to Studio and the origins already on the CORS access list/;
	const OPERATIONS = /The same goes for its operations API/;
	const WILDCARDS = /Harper ignores wildcard origins/;

	it.each([
		{ name: "Harper's default list", http: OPEN },
		{ name: 'an empty list', http: { cors: true, corsAccessList: [] } },
		{ name: 'no list', http: { cors: true } },
		{ name: 'a real origin after a null', http: { cors: true, corsAccessList: [null, SHOP] } },
	])('names Fastify routes that answer every origin today: $name', async ({ http }) => {
		await openAPIs(http);
		expect(enableButton()).not.toBeNull();
		expect(says(FASTIFY)).toBe(true);
	});

	it.each([
		{ name: 'CORS is off', http: { cors: false, corsAccessList: [null] } },
		{ name: 'the list already limits them', http: { cors: true, corsAccessList: [SHOP] } },
	])('is absent when $name', async ({ http }) => {
		await openAPIs(http);
		expect(enableButton()).not.toBeNull();
		expect(says(FASTIFY)).toBe(false);
	});

	it.each([
		{ name: 'follows the HTTP list', network: { port: 9925 }, named: true },
		{ name: 'has its own list', network: OPERATIONS_NETWORK, named: false },
		{ name: 'has CORS off', network: { cors: false }, named: false },
	])('names the operations API only when the button narrows it too: it $name', async ({ network, named }) => {
		await openAPIs(OPEN, '5.4.6', network);
		expect(says(FASTIFY)).toBe(true);
		expect(says(OPERATIONS)).toBe(named);
	});

	it.each([
		{ version: '5.3.7', named: true },
		{ version: '5.4.0-alpha.1', named: false },
	])('says that wildcard origins do not count on Harper $version: $named', async ({ version, named }) => {
		await openAPIs({ cors: true, corsAccessList: [null, 'https://*.example.com'] }, version);
		expect(says(FASTIFY)).toBe(true);
		expect(says(WILDCARDS)).toBe(named);
	});
});
