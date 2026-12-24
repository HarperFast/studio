/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://fabric.harper.fast/" }
 */
import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { getClusterInfo, getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { Cluster } from '@/integrations/api/api.patch';
import { restartInstance } from '@/integrations/api/instance/status/restartInstance';
import { queryErrorHandler } from '@/react-query/queryClient';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosInstance, type AxiosResponse } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIDocs } from './APIDocs';

interface Http {
	cors?: boolean;
	corsAccessList?: unknown;
}

/** A Harper that holds its own configuration file and serves the operations the tab and its button send. */
interface FakeInstance {
	id: string;
	name?: string;
	version?: string;
	/** What host manager last saw it run, when that differs from `version`. */
	reportedVersion?: string;
	status: string;
	http: Http | undefined;
	operationsNetwork: unknown;
	/** What `get_configuration` fails with at the instance's own address. */
	readFailure?: Error;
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
vi.mock('@/features/cluster/queries/getClusterInfoQuery', async (importOriginal) => ({
	...await importOriginal<typeof import('@/features/cluster/queries/getClusterInfoQuery')>(),
	getClusterInfo: vi.fn(),
}));
vi.mock('@/integrations/api/instance/status/restartInstance', () => ({ restartInstance: vi.fn() }));
vi.mock('@/lib/sleep', () => ({ sleep: () => Promise.resolve() }));
vi.mock('sonner', () => ({ toast: { loading: vi.fn(), error: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@/features/instance/apis/explorer/ApiExplorer', () => ({ ApiExplorer: () => <p>API explorer</p> }));

const STUDIO = 'https://fabric.harper.fast';
const SHOP = 'https://shop.example.com';
const BLOG = 'https://blog.example.com';
const WILDCARD = 'https://*.harper.fast';

let writes: { id: string; [setting: string]: unknown }[] = [];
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
	// Harper validates the whole file on every save.
	if (http.corsAccessList !== undefined && !Array.isArray(http.corsAccessList)) {
		throw refusal("Harper config file validation error: 'http.corsAccessList' must be an array", 400);
	}
	target.http = http;
}

function clientOf(id: string, { ownAddress = true } = {}): AxiosInstance {
	return {
		defaults: { baseURL: `https://${id}.example.com:9925/` },
		get: async () => ({ data: { openapi: '3.0.3', paths: {} } }),
		post: async (_url: string, { operation, ...settings }: Record<string, unknown>) => {
			const target = find(id);
			switch (operation) {
				case 'get_configuration':
					if (target.readFailure && ownAddress) { throw target.readFailure; }
					return {
						data: structuredClone({ http: target.http, operationsApi: { network: target.operationsNetwork } }),
					};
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

/** Opens the tab. On a cluster page, `ins-1` is the member its load balancer picks. */
async function openTab(params: typeof INSTANCE_PAGE | typeof CLUSTER_PAGE, ...fakes: FakeInstance[]) {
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
	restarted = [];
	vi.mocked(getClusterInfo).mockImplementation(async () => clusterRecord());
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
		await openTab(INSTANCE_PAGE, instance('ins-1', http, { version: version ?? '5.4.6' }));
		await enableCORS();
		expect(writes).toEqual([{ id: 'ins-1', ...saved }]);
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

	it('is not offered when the configuration has no HTTP section to read', async () => {
		await openTab(INSTANCE_PAGE, instance('ins-1', undefined));
		expect(enableButton()).toBeNull();
	});

	it.each([
		{ name: 'an instance page', params: INSTANCE_PAGE },
		{ name: 'a cluster page', params: CLUSTER_PAGE },
	])('keeps an origin saved since the page read the list, on $name', async ({ params }) => {
		await openTab(params, instance('ins-1', { cors: true, corsAccessList: [SHOP] }));
		find('ins-1').http!.corsAccessList = [SHOP, BLOG];
		await enableCORS();
		expect(find('ins-1').http).toEqual({ cors: true, corsAccessList: [SHOP, BLOG, STUDIO] });
	});

	it('saves nothing over an answer that is not a configuration', async () => {
		await openTab(INSTANCE_PAGE, instance('ins-1', { cors: false, corsAccessList: [SHOP] }));
		find('ins-1').http = undefined;
		await enableCORS();
		expect(writes).toEqual([]);
		expect(lastError()).toBe(
			'Checking the current configuration failed, so nothing was changed.\nThe answer has no http section.',
		);
	});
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
		expect(writes).toEqual([{ id: 'ins-2', http_corsAccessList: [WILDCARD, STUDIO] }]);
		expect(enableButton()).toBeNull();
	});

	it('leaves the list of a member that already allows Studio as it is', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: true, corsAccessList: [null, STUDIO] }),
		);
		await enableCORS();
		expect(writes).toEqual([{ id: 'ins-1', http_cors: true, http_corsAccessList: [SHOP, STUDIO] }]);
		// An earlier save may have written it and stopped before its restart.
		expect(restarted).toEqual(['ins-2', 'ins-1']);
		expect(toast.success).toHaveBeenCalled();
	});

	it('saves nothing when a member cannot be read, and names it with the reason', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: false, corsAccessList: [SHOP] }, { name: 'us-east' }),
		);
		find('ins-2').readFailure = new AxiosError('Network Error', AxiosError.ERR_NETWORK);
		await enableCORS();
		expect(writes).toEqual([]);
		expect(restarted).toEqual([]);
		expect(lastError()).toBe(
			'Checking the current configuration failed, so nothing was changed.\nus-east: Network Error',
		);
		expect(enableButton()).not.toBeNull();
	});

	it("goes by the cluster's own answer when its sign-in opens no member", async () => {
		const readFailure = refusal('Must login', 401);
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: false, corsAccessList: [SHOP] }, { readFailure }),
			instance('ins-2', { cors: false, corsAccessList: [SHOP] }, { readFailure }),
		);
		expect(toast.error).not.toHaveBeenCalled();
		await enableCORS();
		expect(writes).toEqual([]);
		expect(lastError()).toContain('ins-2.example.com: Must login\nins-1.example.com: Must login');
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
		{ name: 'match', other: [null], where: /to the list in Config first/ },
		{ name: 'differ', other: [SHOP], where: /to the list in that instance's own Config first/ },
	])("says where to add an origin when a cluster's lists $name", async ({ other, where }) => {
		await openTab(CLUSTER_PAGE, instance('ins-1', OPEN), instance('ins-2', { cors: true, corsAccessList: other }));
		expect(limited()).toBe(FASTIFY);
		expect(screen.queryByText(where)).not.toBeNull();
	});

	it('stops the click when it would limit something the page had not said, then says it', async () => {
		await openTab(
			CLUSTER_PAGE,
			instance('ins-1', { cors: true, corsAccessList: [SHOP] }),
			instance('ins-2', { cors: true, corsAccessList: [SHOP] }),
		);
		expect(limited()).toBeUndefined();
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
		const http = { cors: true, corsAccessList: [null, 'https://*.example.com'] };
		await openTab(INSTANCE_PAGE, instance('ins-1', http, { version }));
		expect(limited()).toBe(FASTIFY);
		expect(screen.queryByText(/Harper ignores wildcard origins/) !== null).toBe(said);
	});
});
