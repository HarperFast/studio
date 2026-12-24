/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://fabric.harper.fast/" }
 */
import { apiClient } from '@/config/apiClient';
import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { Cluster } from '@/integrations/api/api.patch';
import { restartInstance } from '@/integrations/api/instance/status/restartInstance';
import { queryErrorHandler } from '@/react-query/queryClient';
import { removeEntityQueries } from '@/react-query/removeEntityQueries';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosInstance, type AxiosRequestConfig, type AxiosResponse } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIDocs } from './APIDocs';

interface Http {
	cors?: boolean;
	corsAccessList?: unknown;
}

interface FakeInstance {
	id: string;
	name?: string;
	version?: string;
	reportedVersion?: string | null;
	status: string;
	http: Http | undefined;
	operationsNetwork: unknown;
	ownAddressFailure?: Error;
	ownAddressDelay?: Promise<void>;
}

const { page } = vi.hoisted(() => ({
	page: { params: {}, operationsParams: undefined as unknown, instances: [] as unknown[] },
}));
const INSTANCE_PAGE = { clusterId: 'clu-1', instanceId: 'ins-1' };
const CLUSTER_PAGE = { clusterId: 'clu-1' };

vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...await importOriginal<typeof import('@tanstack/react-router')>(),
	useParams: () => page.params,
}));
vi.mock('@/config/useInstanceClient', () => ({ useInstanceClientIdParams: () => page.operationsParams }));
vi.mock('@/config/getInstanceClient', () => ({ getInstanceClient: ({ id }: { id: string }) => clientOf(id) }));
vi.mock('@/config/useEntityRestURL', () => ({ useEntityRestURL: () => 'https://ins-1.example.com' }));
vi.mock('@/integrations/api/instance/status/restartInstance', () => ({ restartInstance: vi.fn() }));
vi.mock('@/lib/sleep', () => ({ sleep: () => Promise.resolve() }));
vi.mock('sonner', () => ({ toast: { loading: vi.fn(), error: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@/features/instance/apis/explorer/ApiExplorer', () => ({ ApiExplorer: () => <p>API explorer</p> }));

const STUDIO = 'https://fabric.harper.fast';
const SHOP = 'https://shop.example.com';
const BLOG = 'https://blog.example.com';
const WILDCARD = 'https://*.harper.fast';

let writes: { id: string; [setting: string]: unknown }[] = [];
let ownAddressReads: { id: string; [option: string]: unknown }[] = [];
let signedIn = true;
let restarted: string[] = [];

function instance(id: string, http: Http | undefined, overrides: Partial<FakeInstance> = {}): FakeInstance {
	return {
		id,
		version: '5.4.6',
		status: 'RUNNING',
		http,
		// Harper's defaults for the operations API.
		operationsNetwork: { cors: true, corsAccessList: ['*'] },
		...overrides,
	};
}

const instances = () => page.instances as FakeInstance[];
const find = (id: string) => instances().find((candidate) => candidate.id === id)!;

function refusal(message: string, status: number): AxiosError {
	return new AxiosError(
		message,
		undefined,
		undefined,
		undefined,
		{ status, data: { error: message } } as AxiosResponse,
	);
}

function applySettings(target: FakeInstance, { http_cors, http_corsAccessList }: Record<string, unknown>) {
	const http = {
		...target.http,
		...(http_cors === undefined ? {} : { cors: http_cors as boolean }),
		...(http_corsAccessList === undefined ? {} : { corsAccessList: http_corsAccessList }),
	};
	if (http.corsAccessList !== undefined && !Array.isArray(http.corsAccessList)) {
		throw refusal("Harper config file validation error: 'http.corsAccessList' must be an array", 400);
	}
	target.http = http;
}

function clientOf(id: string, { ownAddress = true } = {}): AxiosInstance {
	const madeSignedIn = signedIn;
	return {
		defaults: { baseURL: `https://${id}.example.com:9925/` },
		get: async () => ({ data: { openapi: '3.0.3', paths: {} } }),
		post: async (_url: string, { operation, ...settings }: Record<string, unknown>, config?: AxiosRequestConfig) => {
			const target = find(id);
			switch (operation) {
				case 'get_configuration': {
					const data = structuredClone({
						http: target.http,
						operationsApi: { network: target.operationsNetwork },
						models: { apiKey: 'example' },
					});
					if (ownAddress) {
						ownAddressReads.push({ id, madeSignedIn, ...config });
						await target.ownAddressDelay;
						if (target.ownAddressFailure) { throw target.ownAddressFailure; }
					}
					return { data };
				}
				case 'set_configuration': {
					const { replicated, ...sent } = settings;
					writes.push({ id, ...sent });
					applySettings(target, sent);
					if (!replicated) { return { data: { message: 'ok' } }; }
					const peers = instances().filter((candidate) => candidate !== target);
					return {
						data: {
							message: 'ok',
							replicated: peers.map((peer) => {
								try {
									applySettings(peer, sent);
									return { node: `${peer.id}.example.com`, message: 'ok' };
								} catch (error) {
									return { node: `${peer.id}.example.com`, status: 'failed', reason: `${error}` };
								}
							}),
						},
					};
				}
				default:
					return { data: { version: target.version } };
			}
		},
	} as unknown as AxiosInstance;
}

const clusterRecord = () => ({
	id: 'clu-1',
	instances: instances().map(({ id, name, version, reportedVersion, status }) => ({
		id,
		name,
		version,
		reportedVersion,
		status,
		instanceFqdn: `${id}.example.com`,
		replicationFqdn: `${id}.example.com`,
	})),
} as unknown as Cluster);

let client: QueryClient;
const settled = () => waitFor(() => expect(client.isFetching()).toBe(0));

/** On a cluster page, `ins-1` is the member its load balancer picks. */
async function renderTab(params: typeof INSTANCE_PAGE | typeof CLUSTER_PAGE, ...fakes: FakeInstance[]) {
	page.instances = fakes;
	page.params = params;
	page.operationsParams = {
		entityType: 'instanceId' in params ? 'instance' : 'cluster',
		entityId: 'instanceId' in params ? params.instanceId : params.clusterId,
		instanceClient: clientOf('ins-1', { ownAddress: 'instanceId' in params }),
	} satisfies InstanceClientIdConfig & InstanceTypeConfig;
	client = new QueryClient({ queryCache: new QueryCache({ onError: queryErrorHandler }) });
	client.setQueryData(getClusterInfoQueryOptions('clu-1').queryKey, clusterRecord());
	render(
		<QueryClientProvider client={client}>
			<APIDocs />
		</QueryClientProvider>,
	);
	await screen.findByText('API explorer');
}

async function openTab(...tab: Parameters<typeof renderTab>) {
	await renderTab(...tab);
	await settled();
}

const enableButton = () => screen.queryByRole('button', { name: `Enable CORS for ${STUDIO}` });

async function enableCORS() {
	fireEvent.click(enableButton()!);
	await waitFor(() => expect(screen.queryByText('Enabling CORS...')).toBeNull());
	await settled();
}

const lastError = () => vi.mocked(toast.error).mock.calls.at(-1)?.[1]?.description;

beforeEach(() => {
	writes = [];
	ownAddressReads = [];
	signedIn = true;
	restarted = [];
	vi.spyOn(apiClient, 'get').mockImplementation(async () => ({ data: clusterRecord() }));
	vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
		restarted.push(new URL(instanceClient.defaults.baseURL!).hostname.split('.')[0]);
		return { message: 'ok' };
	});
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('Enable CORS', () => {
	it.each([
		{
			name: "Harper's default list",
			http: { cors: false, corsAccessList: [null] },
			saved: [STUDIO],
		},
		{ name: 'no list', http: { cors: false }, saved: [STUDIO] },
		{ name: 'no CORS settings', http: {}, saved: [STUDIO] },
		{
			name: 'a list of real origins',
			http: { cors: false, corsAccessList: [SHOP] },
			saved: [SHOP, STUDIO],
		},
		{
			name: 'a list of real origins, with CORS on',
			http: { cors: true, corsAccessList: [SHOP] },
			saved: [SHOP, STUDIO],
		},
		{
			name: 'a real origin after a null',
			http: { cors: true, corsAccessList: [null, SHOP] },
			saved: [SHOP, STUDIO],
		},
		{
			name: 'Studio after a null',
			http: { cors: false, corsAccessList: [null, STUDIO] },
			saved: [STUDIO],
		},
		{
			name: "the 'null' origin a sandboxed page sends",
			http: { cors: true, corsAccessList: ['null'] },
			saved: ['null', STUDIO],
		},
		{ name: 'every origin', http: { cors: false, corsAccessList: ['*'] } },
		{
			name: 'every origin after a null',
			http: { cors: false, corsAccessList: [null, SHOP, '*'] },
		},
		{
			name: 'an empty entry',
			http: { cors: true, corsAccessList: ['', SHOP] },
			saved: [SHOP, STUDIO],
		},
		{
			name: 'a wildcard that covers Studio',
			http: { cors: false, corsAccessList: [WILDCARD] },
		},
		{
			name: 'a wildcard Harper does not match before 5.4',
			http: { cors: true, corsAccessList: [WILDCARD] },
			version: '5.3.7',
			saved: [WILDCARD, STUDIO],
		},
		{
			name: 'entries that are no origin',
			http: { cors: true, corsAccessList: [{ origin: SHOP }, 9926, SHOP] },
			saved: [SHOP, STUDIO],
		},
		{
			name: 'a plain string in an edited file',
			http: { cors: true, corsAccessList: SHOP },
			saved: [SHOP, STUDIO],
		},
		{
			name: 'a plain string that names Studio',
			http: { cors: false, corsAccessList: STUDIO },
			saved: [STUDIO],
		},
	])('saves only real origins and Studio over $name', async ({ http, version, saved }) => {
		await openTab(INSTANCE_PAGE, instance('ins-1', http, { version: version ?? '5.4.6' }));
		await enableCORS();
		expect(writes).toEqual([{ id: 'ins-1', http_cors: true, http_corsAccessList: saved }]);
		expect(restarted).toEqual(['ins-1']);
		expect(toast.success).toHaveBeenCalled();
		expect(enableButton()).toBeNull();
	});

	it.each([
		{ name: 'names it', corsAccessList: [SHOP, STUDIO] },
		{ name: 'names it after a null', corsAccessList: [null, STUDIO] },
		{ name: 'allows every origin', corsAccessList: ['*'] },
		{ name: 'has a wildcard that covers it', corsAccessList: [WILDCARD] },
	])('is not offered when the list allows Studio: $name', async ({ corsAccessList }) => {
		await openTab(INSTANCE_PAGE, instance('ins-1', { cors: true, corsAccessList }));
		expect(enableButton()).toBeNull();
		expect(screen.queryByText(/CORS Disabled/)).toBeNull();
	});

	it.each([
		{ name: 'an older member', params: CLUSTER_PAGE, older: { version: '5.3.7' }, offered: true },
		{ name: 'a member of no known version', params: CLUSTER_PAGE, older: { version: undefined }, offered: true },
		{
			name: 'a member its upgrade has not reached',
			params: CLUSTER_PAGE,
			older: { version: '5.4.6', reportedVersion: '5.3.7' },
			offered: true,
		},
		{
			name: 'a member whose upgrade has not reported back',
			params: CLUSTER_PAGE,
			older: { version: '5.4.6', reportedVersion: null },
			offered: true,
		},
		{ name: 'no older member', params: CLUSTER_PAGE, older: { version: '5.4.0' }, offered: false },
		{
			name: 'an older one removed',
			params: CLUSTER_PAGE,
			older: { version: '5.3.7', status: 'REMOVED' },
			offered: false,
		},
		{ name: "one instance's own page", params: INSTANCE_PAGE, older: { version: '5.3.7' }, offered: false },
	])('is offered over a wildcard when a cluster has $name: $offered', async ({ params, older, offered }) => {
		const http = { cors: true, corsAccessList: [WILDCARD] };
		await openTab(params, instance('ins-1', http), instance('ins-2', http, older));
		expect(enableButton() !== null).toBe(offered);
	});

	it.each([{ http: undefined }, { http: null }, { http: 'broken by hand' }, { http: [] }])(
		'is not offered when the configuration has $http for its HTTP section',
		async ({ http }) => {
			await openTab(INSTANCE_PAGE, instance('ins-1', http as Http));
			expect(enableButton()).toBeNull();
		},
	);

	it.each([
		{ name: 'an instance page', params: INSTANCE_PAGE },
		{ name: 'a cluster page', params: CLUSTER_PAGE },
	])('keeps an origin saved since the page read the list, on $name', async ({ params }) => {
		await openTab(params, instance('ins-1', { cors: true, corsAccessList: [SHOP] }));
		find('ins-1').http!.corsAccessList = [SHOP, BLOG];
		await enableCORS();
		expect(find('ins-1').http).toEqual({ cors: true, corsAccessList: [SHOP, BLOG, STUDIO] });
	});

	it.each([{ http: undefined }, { http: null }, { http: 'broken by hand' }, { http: [] }])(
		'saves nothing over an answer with $http for its HTTP section',
		async ({ http }) => {
			await openTab(INSTANCE_PAGE, instance('ins-1', { cors: false, corsAccessList: [SHOP] }));
			find('ins-1').http = http as Http;
			await enableCORS();
			expect(writes).toEqual([]);
			expect(lastError()).toBe(
				'Checking the current configuration failed, so nothing was changed.\nThe configuration has no usable http section.',
			);
		},
	);
});

describe('Enable CORS on a cluster whose members differ', () => {
	it("adds Studio to each member's own list", async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [null] }),
			instance('ins-2', { cors: false, corsAccessList: [SHOP] }),
			instance('ins-3', { cors: true, corsAccessList: [BLOG] }),
		);
		await enableCORS();
		expect(find('ins-1').http).toEqual({ cors: true, corsAccessList: [STUDIO] });
		expect(find('ins-2').http).toEqual({ cors: true, corsAccessList: [SHOP, STUDIO] });
		expect(find('ins-3').http).toEqual({ cors: true, corsAccessList: [BLOG, STUDIO] });
		expect(toast.success).toHaveBeenCalled();
		expect(enableButton()).toBeNull();
	});

	it("keeps nothing of a member's configuration but the CORS settings", async () => {
		await openTab(CLUSTER_PAGE, instance('ins-1', { cors: true, corsAccessList: [STUDIO] }));
		expect(client.getQueryData(['get_configuration', 'clu-1', 'ins-1'])).toEqual({
			http: { cors: true, corsAccessList: [STUDIO] },
			operationsApi: { network: { cors: true, corsAccessList: ['*'] } },
		});
	});

	it("leaves none of its members' configurations behind once the cluster is signed out of", async () => {
		const http = { cors: true, corsAccessList: [SHOP] };
		await openTab(CLUSTER_PAGE, instance('ins-1', http), instance('ins-2', http));
		cleanup();
		removeEntityQueries(client, 'clu-1');
		expect(client.getQueryCache().findAll({ queryKey: ['get_configuration'] })).toEqual([]);
	});

	it('is offered when only a member the page did not reach refuses Studio', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: true, corsAccessList: [STUDIO] }),
			instance('ins-2', { cors: true, corsAccessList: [SHOP] }),
		);
		await enableCORS();
		expect(find('ins-2').http).toEqual({ cors: true, corsAccessList: [SHOP, STUDIO] });
		expect(enableButton()).toBeNull();
	});

	it("saves a member's plain-string list as a list, which Harper would refuse any save without", async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [STUDIO] }),
			instance('ins-2', { cors: false, corsAccessList: SHOP }),
			instance('ins-3', { cors: true, corsAccessList: STUDIO }),
		);
		await enableCORS();
		expect(find('ins-1').http).toEqual({ cors: true, corsAccessList: [STUDIO] });
		expect(find('ins-2').http).toEqual({ cors: true, corsAccessList: [SHOP, STUDIO] });
		expect(find('ins-3').http).toEqual({ cors: true, corsAccessList: [STUDIO] });
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('counts a wildcard on the members that match one, and adds Studio on those too old to', async () => {
		const http = { cors: true, corsAccessList: [null, WILDCARD] };
		await openTab(CLUSTER_PAGE, instance('ins-1', http), instance('ins-2', http, { version: '5.3.7' }));
		await enableCORS();
		expect(find('ins-1').http).toEqual(http);
		expect(find('ins-2').http).toEqual({ cors: true, corsAccessList: [WILDCARD, STUDIO] });
		expect(enableButton()).toBeNull();
	});

	it('leaves the list of a member that already allows Studio as it is', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: true, corsAccessList: [null, STUDIO] }),
		);
		await enableCORS();
		expect(writes).toEqual([
			{ id: 'ins-2', http_cors: true },
			{ id: 'ins-1', http_cors: true, http_corsAccessList: [SHOP, STUDIO] },
		]);
		expect(restarted).toEqual(['ins-2', 'ins-1']);
		expect(toast.success).toHaveBeenCalled();
	});

	it("keeps a refusal in the cluster's own answer while the member behind it cannot be read", async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [STUDIO] }, {
				ownAddressFailure: refusal('Service Unavailable', 503),
			}),
			instance('ins-2', { cors: true, corsAccessList: [STUDIO] }),
		);
		expect(enableButton()).not.toBeNull();
	});

	it("never judges a member by the cluster's own answer while it is still being read", async () => {
		let answer = () => {};
		const ownAddressDelay = new Promise<void>((resolve) => {
			answer = resolve;
		});
		await renderTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: true, corsAccessList: [WILDCARD] }, { ownAddressDelay }),
			instance('ins-2', { cors: true, corsAccessList: [STUDIO] }, { version: '5.3.7' }),
		);
		expect(enableButton()).toBeNull();
		answer();
		await settled();
		expect(enableButton()).toBeNull();
	});

	it('gives up on a member at its first gateway error, or once the page is left', async () => {
		await openTab(CLUSTER_PAGE, instance('ins-1', { cors: true, corsAccessList: [STUDIO] }));
		expect(ownAddressReads).toEqual([
			{ id: 'ins-1', madeSignedIn: true, signal: expect.any(AbortSignal), skipGatewayRetry: true },
		]);
	});

	it('saves nothing when a member cannot be read, and names it with the reason', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: false, corsAccessList: [SHOP] }, { name: 'us-east' }),
		);
		find('ins-2').ownAddressFailure = new AxiosError('Network Error', AxiosError.ERR_NETWORK);
		await enableCORS();
		expect(writes).toEqual([]);
		expect(restarted).toEqual([]);
		expect(lastError()).toBe(
			'Checking the current configuration failed, so nothing was changed.\nus-east: Network Error',
		);
		expect(enableButton()).not.toBeNull();
	});

	it("goes by the cluster's own answer when its sign-in opens no member", async () => {
		const ownAddressFailure = refusal('Must login', 401);
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }, { ownAddressFailure }),
			instance('ins-2', { cors: false, corsAccessList: [SHOP] }, { ownAddressFailure }),
		);
		expect(toast.error).not.toHaveBeenCalled();
		await enableCORS();
		expect(writes).toEqual([]);
		expect(lastError()).toContain('ins-2.example.com: Must login\nins-1.example.com: Must login');
		// Once by the page, once by the click and once by the refresh after it.
		expect(ownAddressReads.map(({ id }) => id)).toEqual(['ins-2', 'ins-1', 'ins-2', 'ins-1', 'ins-2', 'ins-1']);
	});

	it('stays on offer while a member that has never answered is asked again', async () => {
		const http = { cors: false, corsAccessList: [SHOP] };
		await openTab(CLUSTER_PAGE, instance('ins-1', http, { ownAddressFailure: refusal('Must login', 401) }));
		find('ins-1').ownAddressDelay = new Promise(() => {});
		await act(async () => {
			void client.invalidateQueries({ queryKey: ['get_configuration', 'clu-1', 'ins-1'] });
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		expect(client.isFetching()).toBe(1);
		expect(enableButton()).not.toBeNull();
	});

	it("is not brought back by a member's first read that outlasts the save", async () => {
		let answer = () => {};
		const late = new Promise<void>((resolve) => {
			answer = resolve;
		});
		await renderTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: false, corsAccessList: [BLOG] }, { ownAddressDelay: late }),
		);
		await waitFor(() => expect(enableButton()).not.toBeNull());
		delete find('ins-2').ownAddressDelay;
		fireEvent.click(enableButton()!);
		// At once, so that a second click can't start another save.
		expect(screen.queryByText('Enabling CORS...')).not.toBeNull();
		await waitFor(() => expect(toast.success).toHaveBeenCalled());
		await waitFor(() => expect(screen.queryByText('Enabling CORS...')).toBeNull());
		answer();
		await settled();
		expect(find('ins-2').http).toEqual({ cors: true, corsAccessList: [BLOG, STUDIO] });
		expect(client.getQueryData(['get_configuration', 'clu-1', 'ins-2'])).toMatchObject({ http: find('ins-2').http });
		expect(enableButton()).toBeNull();
	});

	it("is not brought back by a member's first read that starts during the save and outlasts it", async () => {
		const http = { cors: false, corsAccessList: [SHOP] };
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', http, { ownAddressFailure: refusal('Must login', 401) }),
			instance('ins-2', http),
		);
		delete find('ins-1').ownAddressFailure;
		let answer = () => {};
		// While `ins-2` restarts, the window regains focus.
		vi.mocked(restartInstance).mockImplementationOnce(async () => {
			find('ins-1').ownAddressDelay = new Promise((resolve) => {
				answer = resolve;
			});
			void client.refetchQueries({ queryKey: ['get_configuration', 'clu-1', 'ins-1'] });
			delete find('ins-1').ownAddressDelay;
			return { message: 'ok' };
		});
		fireEvent.click(enableButton()!);
		await waitFor(() => expect(toast.success).toHaveBeenCalled());
		await waitFor(() => expect(screen.queryByText('Enabling CORS...')).toBeNull());
		answer();
		await settled();
		expect(find('ins-1').http).toEqual({ cors: true, corsAccessList: [SHOP, STUDIO] });
		expect(client.getQueryData(['get_configuration', 'clu-1', 'ins-1'])).toMatchObject({ http: find('ins-1').http });
		expect(enableButton()).toBeNull();
	});

	it('asks a member again only with a sign-in that still stands', async () => {
		await openTab(CLUSTER_PAGE, instance('ins-1', { cors: false, corsAccessList: [SHOP] }));
		expect(ownAddressReads.map(({ madeSignedIn }) => madeSignedIn)).toEqual([true]);
		signedIn = false;
		await client.invalidateQueries({ queryKey: ['get_configuration', 'clu-1', 'ins-1'] });
		expect(ownAddressReads.map(({ madeSignedIn }) => madeSignedIn)).toEqual([true, false]);
	});

	it("goes by the cluster's own answer once a member can no longer be read", async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: true, corsAccessList: [STUDIO] }),
			instance('ins-2', { cors: false, corsAccessList: [SHOP] }),
		);
		expect(enableButton()).not.toBeNull();
		find('ins-2').ownAddressFailure = refusal('Must login', 401);
		await client.invalidateQueries({ queryKey: ['get_configuration'] });
		await waitFor(() => expect(enableButton()).toBeNull());
	});
});

describe('the warning beside the button', () => {
	const OFF = { cors: false, corsAccessList: [STUDIO] };
	const ON = { cors: true, corsAccessList: [STUDIO] };
	const UNLISTED = { cors: true, corsAccessList: [SHOP] };
	const NONE = 'CORS Disabled: HTTP API Not Accessible';
	const SOME = 'HTTP API Not Accessible on Some Instances';

	it.each([
		{ name: 'an instance with CORS off', https: [OFF], title: NONE, text: 'This instance has CORS disabled' },
		{
			name: 'an instance that does not list Studio',
			https: [UNLISTED],
			title: NONE,
			text: `This instance has CORS enabled, but ${STUDIO} is not allowed`,
		},
		{ name: 'a cluster with CORS off', https: [OFF, OFF], title: NONE, text: 'This cluster has CORS disabled' },
		{
			name: 'a cluster whose members refuse Studio for different reasons',
			https: [OFF, UNLISTED],
			title: NONE,
			text: `This cluster has CORS enabled, but ${STUDIO} is not allowed`,
		},
		{ name: 'a cluster with one member off', https: [ON, OFF], title: SOME, text: "Some of this cluster's instances" },
	])('says why Studio is refused by $name', async ({ https, title, text }) => {
		const fakes = https.map((http, i) => instance(`ins-${i + 1}`, http));
		await openTab(fakes.length > 1 ? CLUSTER_PAGE : INSTANCE_PAGE, ...fakes);
		expect(screen.queryByText(title)).not.toBeNull();
		expect(screen.queryByText(text, { exact: false })).not.toBeNull();
	});
});

describe('the note on what the button limits', () => {
	const OPEN = { cors: true, corsAccessList: [null] };
	const OPEN_WITH_WILDCARD = { cors: true, corsAccessList: [null, 'https://*.example.com'] };
	const FOLLOWS_HTTP = { port: 9925 };
	const FASTIFY = 'any Fastify routes in its apps';
	const OPERATIONS = 'its operations API (from the next full restart)';
	const limited = () =>
		screen.queryByText(/The button below also limits/)?.textContent
			.match(/also limits (.*) to Studio and the origins already on (?:the|each instance's) CORS access list/)?.[1];

	it.each([
		{ name: "Harper's default list", http: OPEN },
		{ name: 'an empty list', http: { cors: true, corsAccessList: [] } },
		{ name: 'no list', http: { cors: true } },
		{ name: 'a real origin after a null', http: { cors: true, corsAccessList: [null, SHOP] } },
	])('names Fastify routes that answer every origin today: $name', async ({ http }) => {
		await openTab(INSTANCE_PAGE, instance('ins-1', http));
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
		await openTab(INSTANCE_PAGE, instance('ins-1', http, network && { operationsNetwork: network }));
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
		await openTab(INSTANCE_PAGE, instance('ins-1', http, { operationsNetwork: network }));
		expect(limited()).toBe(named);
	});

	it('names what the button limits on any member of a cluster', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: true, corsAccessList: [STUDIO] }),
			instance('ins-2', OPEN),
			instance('ins-3', { cors: false, corsAccessList: [null] }, { operationsNetwork: { cors: true } }),
		);
		expect(limited()).toBe(`${FASTIFY} and ${OPERATIONS}`);
	});

	it.each([
		{ page: 'an instance', params: INSTANCE_PAGE, where: /to the list in Config first/ },
		{ page: 'a cluster', params: CLUSTER_PAGE, where: /to the list in that instance's own Config first/ },
	])("sends an origin to the Config that saves it to one instance, on $page's page", async ({ params, where }) => {
		await openTab(params, instance('ins-1', OPEN), instance('ins-2', OPEN));
		expect(limited()).toBe(FASTIFY);
		expect(screen.queryByText(where)).not.toBeNull();
	});

	it.each([
		{ name: 'its list changed', status: 'RUNNING', opened: [SHOP] },
		{ name: 'it had not started', status: 'STARTING', opened: [null] },
	])('stops a click that would limit a member the page said nothing of, when $name, then says it', async (
		{ status, opened },
	) => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: true, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: true, corsAccessList: opened }, { status }),
		);
		expect(limited()).toBeUndefined();
		find('ins-2').status = 'RUNNING';
		find('ins-2').http!.corsAccessList = [null];

		await enableCORS();
		expect(writes).toEqual([]);
		expect(lastError()).toContain(`ins-2.example.com: This would also limit ${FASTIFY}`);
		expect(limited()).toBe(FASTIFY);

		await enableCORS();
		expect(find('ins-1').http!.corsAccessList).toEqual([SHOP, STUDIO]);
		expect(find('ins-2').http!.corsAccessList).toEqual([STUDIO]);
	});

	it.each([
		{ version: '5.3.7', said: true },
		{ version: '5.4.0-alpha.1', said: false },
	])('says that wildcard origins do not count on Harper $version: $said', async ({ version, said }) => {
		await openTab(INSTANCE_PAGE, instance('ins-1', OPEN_WITH_WILDCARD, { version }));
		expect(limited()).toBe(FASTIFY);
		expect(screen.queryByText(/Harper ignores wildcard origins/) !== null).toBe(said);
	});

	it('says so for an older member that has yet to start, which a click can reach by then', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', OPEN_WITH_WILDCARD),
			instance('ins-2', OPEN_WITH_WILDCARD, { version: '5.3.7', status: 'STARTING' }),
		);
		expect(limited()).toBe(FASTIFY);
		expect(screen.queryByText(/Harper ignores wildcard origins/)).not.toBeNull();
	});
});
