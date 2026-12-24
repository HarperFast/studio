/** @vitest-environment jsdom */
import { connectsThroughProxy, getInstanceClient } from '@/config/getInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { postOperation, recordEncodingFor } from '@/integrations/api/instance/database/recordEncoding';
import { afterEach, describe, expect, it, vi } from 'vitest';

const INSTANCE_ID = 'ins-123';
const DIRECT_URL = 'https://my-instance.example.com:9925/';

function stubAuthStore({
	operationToken,
	fabricConnect = false,
	basicAuth,
	basicAuthUrl = DIRECT_URL,
}: {
	operationToken?: string;
	fabricConnect?: boolean;
	basicAuth?: { username: string; password: string };
	/** The URL the stored credential was entered for; `null` stores it without one, as sign-ins did before #2167. */
	basicAuthUrl?: string | null;
}) {
	vi.spyOn(authStore, 'getOperationToken').mockReturnValue(operationToken);
	vi.spyOn(authStore, 'checkForFabricConnect').mockReturnValue(fabricConnect);
	vi.spyOn(authStore, 'getOperationsUrl').mockReturnValue(DIRECT_URL);
	const url = basicAuthUrl === null ? {} : { url: basicAuthUrl };
	authStore.flagForBasicAuth(INSTANCE_ID, basicAuth ? { ...basicAuth, ...url } : null);
}

function authHeader(client: ReturnType<typeof getInstanceClient>): unknown {
	return (client.defaults.headers as Record<string, unknown>).Authorization;
}

/** The request `client` puts on the wire: axios's own fetch adapter builds it, and only `fetch` is stubbed. */
async function sentRequest(client: ReturnType<typeof getInstanceClient>): Promise<Request> {
	const fetch = vi.fn((_input: URL | Request | string, _init?: RequestInit) =>
		Promise.resolve(new Response('{}', { headers: { 'Content-Type': 'application/json' } }))
	);
	client.defaults.adapter = 'fetch';
	client.defaults.env = { fetch };
	await client.post('/', { operation: 'user_info' });
	return fetch.mock.calls[0][0] as Request;
}

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe('getInstanceClient', () => {
	it('stamps a request with the connection and token current when it is made, not a microtask later', async () => {
		stubAuthStore({ operationToken: 'jwt-old' });
		let token = 'jwt-old';
		let generation = 1;
		vi.spyOn(authStore, 'getOperationToken').mockImplementation(() => token);
		vi.spyOn(authStore, 'getConnectionGeneration').mockImplementation(() => generation);
		const client = getInstanceClient({ id: INSTANCE_ID });
		const sent: { headers: { Authorization?: unknown }; __connectionGeneration?: number }[] = [];
		client.defaults.adapter = async (config) => {
			sent.push(config);
			return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
		};

		const pending = client.post('/', { operation: 'user_info' });
		token = 'jwt-new';
		generation = 2;
		await pending;

		expect(sent[0].__connectionGeneration).toBe(1);
		expect(sent[0].headers.Authorization).toBe('Bearer jwt-old');
	});

	it.each(['json', 'cbor'] as const)(
		'cancels a %s record write when the connection is replaced before it is sent',
		async (encoding) => {
			stubAuthStore({ operationToken: 'jwt-abc' });
			// Read as 1 when the write is issued (and again after the CBOR codec loads), 2 by the time it is sent.
			const generation = vi.spyOn(authStore, 'getConnectionGeneration').mockReturnValue(2).mockReturnValueOnce(1);
			if (encoding === 'cbor') {
				generation.mockReturnValueOnce(1);
			}
			const client = getInstanceClient({ id: INSTANCE_ID });
			const adapter = vi.fn();
			client.defaults.adapter = adapter;

			await expect(postOperation(client, { operation: 'update', records: [{ id: 'o1' }] }, encoding)).rejects
				.toMatchObject({ code: 'ERR_CANCELED' });
			expect(adapter).not.toHaveBeenCalled();
		},
	);

	it('connects directly with a Bearer token when a Fabric Connect JWT is held', () => {
		stubAuthStore({ operationToken: 'jwt-abc', fabricConnect: true });

		const client = getInstanceClient({ id: INSTANCE_ID });

		expect(authHeader(client)).toBe('Bearer jwt-abc');
		expect(client.defaults.baseURL).toBe(DIRECT_URL);
		expect(client.defaults.withCredentials).toBe(false);
		expect(client.defaults.auth).toBeUndefined();
	});

	it('routes through the proxy when flagged for Fabric Connect but holding no token', () => {
		stubAuthStore({ fabricConnect: true });

		const client = getInstanceClient({ id: INSTANCE_ID });

		expect(authHeader(client)).toBeUndefined();
		expect(client.defaults.baseURL).toContain(`/HDBInstance/${INSTANCE_ID}/operation`);
		expect(client.defaults.withCredentials).toBe(true);
	});

	it('ignores the token and uses the proxy when forceFabricConnect is set', () => {
		stubAuthStore({ operationToken: 'jwt-abc', fabricConnect: true });

		const client = getInstanceClient({ id: INSTANCE_ID, forceFabricConnect: true });

		expect(authHeader(client)).toBeUndefined();
		expect(client.defaults.baseURL).toContain(`/HDBInstance/${INSTANCE_ID}/operation`);
	});

	it('prefers basic auth over a stale Fabric Connect token', () => {
		const basicAuth = { username: 'admin', password: 'pw' };
		stubAuthStore({ operationToken: 'jwt-abc', basicAuth });

		const client = getInstanceClient({ id: INSTANCE_ID });

		expect(authHeader(client)).toBeUndefined();
		expect(client.defaults.auth).toEqual(basicAuth);
		expect(client.defaults.baseURL).toBe(DIRECT_URL);
		expect(client.defaults.withCredentials).toBe(false);
	});

	it('falls back to cookie-based direct connect with no token, flag, or basic auth', () => {
		stubAuthStore({});

		const client = getInstanceClient({ id: INSTANCE_ID });

		expect(authHeader(client)).toBeUndefined();
		expect(client.defaults.baseURL).toBe(DIRECT_URL);
		expect(client.defaults.withCredentials).toBe(true);
	});

	it('disableFabricConnect suppresses both the token and proxy routing', () => {
		stubAuthStore({ operationToken: 'jwt-abc', fabricConnect: true });

		const client = getInstanceClient({ id: INSTANCE_ID, disableFabricConnect: true });

		expect(authHeader(client)).toBeUndefined();
		expect(client.defaults.baseURL).toBe(DIRECT_URL);
		expect(client.defaults.withCredentials).toBe(true);
	});

	it('forceOperationToken sends the Bearer token even when a basic-auth entry exists', () => {
		stubAuthStore({ operationToken: 'jwt-abc', basicAuth: { username: 'admin', password: 'pw' } });

		const client = getInstanceClient({ id: INSTANCE_ID, operationsUrl: DIRECT_URL, forceOperationToken: true });

		expect(authHeader(client)).toBe('Bearer jwt-abc');
		expect(client.defaults.auth).toBeUndefined();
		expect(client.defaults.baseURL).toBe(DIRECT_URL);
	});

	it('builds clients the record editor reads as proxied or direct', () => {
		stubAuthStore({ fabricConnect: true });
		expect(recordEncodingFor(getInstanceClient({ id: INSTANCE_ID }))).toBe('json');
		expect(recordEncodingFor(getInstanceClient({ id: 'clu-123' }))).toBe('json');

		stubAuthStore({ operationToken: 'jwt-abc', fabricConnect: true });
		expect(recordEncodingFor(getInstanceClient({ id: INSTANCE_ID }))).toBe('cbor');
	});

	it('routes a cluster id through the /Cluster proxy path under Fabric Connect', () => {
		stubAuthStore({ fabricConnect: true });

		const client = getInstanceClient({ id: 'clu-123' });

		expect(client.defaults.baseURL).toContain('/Cluster/clu-123/operation');
		expect(authHeader(client)).toBeUndefined();
	});
});

describe('a stored Basic Auth credential', () => {
	const basicAuth = { username: 'admin', password: 'pw' };
	const BASIC = `Basic ${btoa('admin:pw')}`;
	const OLD_URL = 'https://old-address.example.com:9925/';

	it('goes to the URL it was entered for', async () => {
		stubAuthStore({ basicAuth });

		const request = await sentRequest(getInstanceClient({ id: INSTANCE_ID }));

		expect(request.url).toBe(DIRECT_URL);
		expect(request.headers.get('Authorization')).toBe(BASIC);
		expect(request.credentials).toBe('omit');
	});

	it.each([
		['the stored sign-in URL', {}, OLD_URL],
		['a URL its caller names', { operationsUrl: 'https://my-instance.example.com:9926/' }, DIRECT_URL],
		['another port', { port: 9926 }, DIRECT_URL],
		['another scheme', { secure: false }, DIRECT_URL],
		['another path on its host', { operationsUrl: 'https://my-instance.example.com:9925/other/' }, DIRECT_URL],
	])("stays off a client built for %s it was not entered for, which goes on that host's cookies", async (
		_,
		params,
		enteredFor,
	) => {
		stubAuthStore({ basicAuth, basicAuthUrl: enteredFor });

		const request = await sentRequest(getInstanceClient({ id: INSTANCE_ID, ...params }));

		expect(request.headers.get('Authorization')).toBeNull();
		expect(request.credentials).toBe('include');
	});

	it.each([
		['without its trailing slash', 'https://my-instance.example.com:9925'],
		['in capitals', 'HTTPS://MY-INSTANCE.EXAMPLE.COM:9925/'],
	])('goes to the URL it was entered for when that was spelled %s', async (_, enteredFor) => {
		stubAuthStore({ basicAuth, basicAuthUrl: enteredFor });

		const request = await sentRequest(getInstanceClient({ id: INSTANCE_ID }));

		expect(request.headers.get('Authorization')).toBe(BASIC);
	});

	it('goes to a default port however either side spells it', async () => {
		stubAuthStore({ basicAuth, basicAuthUrl: 'https://my-instance.example.com:443/' });

		const request = await sentRequest(
			getInstanceClient({ id: INSTANCE_ID, operationsUrl: 'https://my-instance.example.com' }),
		);

		expect(request.headers.get('Authorization')).toBe(BASIC);
	});

	it("goes to a relative URL, such as Local Studio's, only as it was entered", () => {
		stubAuthStore({ basicAuth, basicAuthUrl: '/' });

		expect(getInstanceClient({ id: INSTANCE_ID, operationsUrl: '/' }).defaults.auth).toEqual(basicAuth);
		expect(getInstanceClient({ id: INSTANCE_ID }).defaults.auth).toBeUndefined();
	});

	it.each([DIRECT_URL, OLD_URL])('stored before its URL was recorded, still goes to %s', async (operationsUrl) => {
		stubAuthStore({ basicAuth, basicAuthUrl: null });
		expect(localStorage.getItem(`Studio:BasicAuth:${INSTANCE_ID}`)).toBe(btoa(JSON.stringify(basicAuth)));

		const request = await sentRequest(getInstanceClient({ id: INSTANCE_ID, operationsUrl }));

		expect(request.headers.get('Authorization')).toBe(BASIC);
		expect(request.credentials).toBe('omit');
	});

	it('goes with its new password once that is stored, on a client built with the old one', async () => {
		stubAuthStore({ basicAuth });
		const client = getInstanceClient({ id: INSTANCE_ID });
		const changed = { ...basicAuth, password: 'changed' };
		authStore.flagForBasicAuth(INSTANCE_ID, { ...changed, url: DIRECT_URL });

		expect((await sentRequest(client)).headers.get('Authorization')).toBe(`Basic ${btoa('admin:changed')}`);
	});

	it("never becomes another user's, or nobody's, on a client already built", async () => {
		stubAuthStore({ basicAuth });
		const client = getInstanceClient({ id: INSTANCE_ID });

		authStore.flagForBasicAuth(INSTANCE_ID, { username: 'someone-else', password: 'pw', url: DIRECT_URL });
		expect((await sentRequest(client)).headers.get('Authorization')).toBe(BASIC);

		authStore.flagForBasicAuth(INSTANCE_ID, null);
		expect((await sentRequest(client)).headers.get('Authorization')).toBe(BASIC);
	});

	it('gives way to one the caller set, as signing in does', async () => {
		stubAuthStore({ basicAuth });
		const client = getInstanceClient({ id: INSTANCE_ID });
		const typed = { ...basicAuth, password: 'typed' };
		client.defaults.auth = typed;

		expect((await sentRequest(client)).headers.get('Authorization')).toBe(`Basic ${btoa('admin:typed')}`);
	});

	it('entered for another URL still outranks a Fabric Connect token, so neither goes', async () => {
		stubAuthStore({ basicAuth, basicAuthUrl: OLD_URL, operationToken: 'jwt-abc' });

		const request = await sentRequest(getInstanceClient({ id: INSTANCE_ID }));

		expect(request.url).toBe(DIRECT_URL);
		expect(request.headers.get('Authorization')).toBeNull();
		expect(request.credentials).toBe('include');
	});
});

describe('connectsThroughProxy', () => {
	const basicAuth = { username: 'admin', password: 'pw' };

	it.each([
		['a held Fabric Connect JWT', { operationToken: 'jwt-abc', fabricConnect: true }, false],
		['the Fabric Connect flag with no token', { fabricConnect: true }, true],
		['basic auth under the Fabric Connect flag', { operationToken: 'jwt-abc', fabricConnect: true, basicAuth }, true],
		['basic auth alone', { operationToken: 'jwt-abc', basicAuth }, false],
		[
			'basic auth for another URL under the Fabric Connect flag',
			{ operationToken: 'jwt-abc', fabricConnect: true, basicAuth, basicAuthUrl: 'https://old.example.com:9925/' },
			true,
		],
		['no token, flag, or basic auth', {}, false],
	])('agrees with the client getInstanceClient builds for %s', (_name, auth, expected) => {
		stubAuthStore(auth);

		const client = getInstanceClient({ id: INSTANCE_ID });

		expect(client.defaults.baseURL?.includes(`/HDBInstance/${INSTANCE_ID}/operation`)).toBe(expected);
		expect(connectsThroughProxy(INSTANCE_ID)).toBe(expected);
		expect(authStore.isDirectConnection(INSTANCE_ID)).toBe(!expected);
	});
});
