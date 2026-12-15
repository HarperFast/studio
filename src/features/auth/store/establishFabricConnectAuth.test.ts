/** @vitest-environment jsdom */
import type { LocalUser } from '@/integrations/api/api.patch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getInstanceClient = vi.fn();
const createInstanceAuthenticationTokens = vi.fn();
const refreshInstanceOperationToken = vi.fn();
const getInstanceUserInfo = vi.fn();

vi.mock('@/config/getInstanceClient', () => ({
	getInstanceClient: (...args: unknown[]) => getInstanceClient(...args),
}));
vi.mock('@/integrations/api/instance/auth/createInstanceAuthenticationTokens', () => ({
	createInstanceAuthenticationTokens: (...args: unknown[]) => createInstanceAuthenticationTokens(...args),
	refreshInstanceOperationToken: (...args: unknown[]) => refreshInstanceOperationToken(...args),
}));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({
	getInstanceUserInfo: (...args: unknown[]) => getInstanceUserInfo(...args),
}));

const PROXY_URL = 'https://manager.example.com/HDBInstance/ins-1/operation';
const DIRECT_URL = 'https://instance.example.com:9925/';
const directUser = { username: 'direct-user' };
const proxyUser = { username: 'proxy-user' };

// Imported after the mocks are registered.
const { authStore } = await import('@/features/auth/store/authStore');

describe('authStore.establishFabricConnectAuth', () => {
	beforeEach(() => {
		// getInstanceClient is called with { forceFabricConnect: true } for the proxy client and with
		// an operationsUrl for the direct client. Hand back objects we can tell apart by baseURL.
		getInstanceClient.mockImplementation(({ forceFabricConnect }: { forceFabricConnect?: boolean }) => ({
			defaults: { baseURL: forceFabricConnect ? PROXY_URL : DIRECT_URL },
		}));
		createInstanceAuthenticationTokens.mockResolvedValue({
			operationToken: 'jwt-token',
			refreshToken: 'refresh-token',
		});
	});

	afterEach(() => {
		authStore.flagForFabricConnect('ins-1', false);
		localStorage.clear();
		vi.clearAllMocks();
	});

	it('connects directly with the JWT when the instance is reachable', async () => {
		getInstanceUserInfo.mockResolvedValue(directUser);

		const user = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });

		expect(user).toBe(directUser);
		expect(authStore.getOperationToken('ins-1')).toBe('jwt-token');
		expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(true);
		expect(authStore.checkForFabricConnect('ins-1')).toBe(true);
		// Remembered for the cluster landing page's "Last used" pill.
		expect(authStore.getLastConnectMode('ins-1')).toBe('fabric');
	});

	it('drops the JWT and falls back to the proxy when direct connect is unreachable', async () => {
		getInstanceUserInfo.mockImplementation((
			{ instanceClient }: { instanceClient: { defaults: { baseURL: string } } },
		) =>
			instanceClient.defaults.baseURL === DIRECT_URL
				? Promise.reject(new Error('CORS'))
				: Promise.resolve(proxyUser)
		);

		const user = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });

		expect(user).toBe(proxyUser);
		// No token retained in proxy mode, but the connection is still resolved.
		expect(authStore.getOperationToken('ins-1')).toBeUndefined();
		expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(true);
		expect(authStore.checkForFabricConnect('ins-1')).toBe(true);
	});

	it.each([
		['directly', () => directUser],
		[
			'through the proxy',
			({ instanceClient }: { instanceClient: { defaults: { baseURL: string } } }) =>
				instanceClient.defaults.baseURL === DIRECT_URL ? Promise.reject(new Error('CORS')) : proxyUser,
		],
	])('records the cluster it is given with a sign-in made %s (#2200)', async (_, answer) => {
		getInstanceUserInfo.mockImplementation(answer);

		await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, clusterId: 'clu-1' });

		expect(authStore.signInsOfCluster('clu-1')).toEqual(['ins-1']);
		expect(localStorage.getItem('Studio:SignInCluster:ins-1')).toBe('clu-1');
		authStore.signOutLocally('ins-1');
	});

	it('shares one in-flight request for concurrent calls', async () => {
		getInstanceUserInfo.mockResolvedValue(directUser);

		const [a, b] = await Promise.all([
			authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL }),
			authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL }),
		]);

		expect(a).toBe(directUser);
		expect(b).toBe(directUser);
		expect(createInstanceAuthenticationTokens).toHaveBeenCalledTimes(1);
	});

	it('reports a mint that fails after a sign-out as the sign-out', async () => {
		const mintFailure = new Error('Network Error');
		let rejectMint!: (error: Error) => void;
		createInstanceAuthenticationTokens.mockReturnValue(new Promise((_, reject) => (rejectMint = reject)));

		const connecting = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });
		authStore.signOutAllLocally();
		rejectMint(mintFailure);

		await expect(connecting).rejects.toMatchObject({ name: 'SignedOutWhileConnectingError', cause: mintFailure });
	});

	it('clears resolution and rethrows when no token can be obtained', async () => {
		createInstanceAuthenticationTokens.mockRejectedValue(new Error('proxy unauthorized'));

		await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL }))
			.rejects.toThrow('proxy unauthorized');
		expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(false);
	});

	it('clears resolution and rethrows when both direct and proxy verification fail', async () => {
		// Token mints, but neither the direct probe nor the proxy fallback can reach the instance — the
		// half-resolved {mode:'proxy'} entry must be cleared so the next navigation retries.
		getInstanceUserInfo.mockRejectedValue(new Error('unreachable'));

		await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL }))
			.rejects.toThrow('unreachable');
		expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(false);
		expect(authStore.getOperationToken('ins-1')).toBeUndefined();
	});

	it('skips the direct Bearer probe and uses the proxy when no direct operations URL is known', async () => {
		// Without a concrete direct URL, a Bearer request would be sent to the stored key (possibly the
		// proxy origin) — so it must go straight to proxy mode and never probe directly.
		getInstanceUserInfo.mockResolvedValue(proxyUser);

		const user = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: null });

		expect(user).toBe(proxyUser);
		expect(authStore.getOperationToken('ins-1')).toBeUndefined();
		expect(getInstanceUserInfo).toHaveBeenCalledTimes(1);
		expect(getInstanceUserInfo.mock.calls[0][0].instanceClient.defaults.baseURL).toBe(PROXY_URL);
	});

	it('refuses to send the Bearer token to a proxy URL and falls back to the proxy', async () => {
		// A proxy-looking operations URL must never receive the instance JWT directly.
		getInstanceUserInfo.mockResolvedValue(proxyUser);

		const user = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: PROXY_URL });

		expect(user).toBe(proxyUser);
		expect(authStore.getOperationToken('ins-1')).toBeUndefined();
		expect(getInstanceUserInfo).toHaveBeenCalledTimes(1);
		expect(getInstanceUserInfo.mock.calls[0][0].instanceClient.defaults.baseURL).toBe(PROXY_URL);
	});

	describe('with tokens minted elsewhere', () => {
		const tokens = { operationToken: 'setup-token', refreshToken: 'setup-refresh' };

		it('connects directly with them, minting nothing', async () => {
			getInstanceUserInfo.mockResolvedValue(directUser);

			const user = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });

			expect(user).toBe(directUser);
			expect(authStore.getOperationToken('ins-1')).toBe('setup-token');
			expect(createInstanceAuthenticationTokens).not.toHaveBeenCalled();
		});

		it('throws instead of falling back to the proxy, and keeps nothing resolved', async () => {
			getInstanceUserInfo.mockRejectedValue(new Error('CORS'));

			await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens })).rejects
				.toThrow('could not be reached directly');

			expect(getInstanceUserInfo).toHaveBeenCalledTimes(1);
			expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(false);
			expect(authStore.checkForFabricConnect('ins-1')).toBe(false);
		});

		it('neither joins nor becomes the shared in-flight connect', async () => {
			let answerMint: (value: { operationToken: string }) => void = () => undefined;
			createInstanceAuthenticationTokens.mockReturnValueOnce(
				new Promise((resolve) => {
					answerMint = resolve;
				}),
			);
			getInstanceUserInfo.mockResolvedValue(directUser);
			const plain = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });

			const withTokens = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });
			await expect(withTokens).resolves.toBe(directUser);
			expect(authStore.getOperationToken('ins-1')).toBe('setup-token');

			answerMint({ operationToken: 'jwt-token' });
			await expect(plain).rejects.toThrow('replaced');
			expect(authStore.getOperationToken('ins-1')).toBe('setup-token');
			expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(true);

			const mintsBefore = createInstanceAuthenticationTokens.mock.calls.length;
			const joined = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });
			const later = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });
			await Promise.allSettled([joined, later]);
			expect(createInstanceAuthenticationTokens.mock.calls.length).toBe(mintsBefore + 1);
		});

		it('leaves the existing connection alone when it fails before claiming, for want of a direct address', async () => {
			getInstanceUserInfo.mockResolvedValue(directUser);
			await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });

			await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: PROXY_URL, tokens })).rejects
				.toThrow('could not be reached directly');

			expect(authStore.getOperationToken('ins-1')).toBe('jwt-token');
		});

		it('is not erased when an ordinary connect that never claimed fails afterwards', async () => {
			let refuseMint: (error: Error) => void = () => undefined;
			createInstanceAuthenticationTokens.mockReturnValueOnce(
				new Promise((_resolve, reject) => {
					refuseMint = reject;
				}),
			);
			getInstanceUserInfo.mockResolvedValue(directUser);
			const plain = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });
			await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });

			refuseMint(new Error('proxy down'));
			await expect(plain).rejects.toThrow('proxy down');

			expect(authStore.getOperationToken('ins-1')).toBe('setup-token');
			expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(true);
		});

		it('is not erased by an ordinary connect that starts after it claimed and fails before claiming', async () => {
			let answerDirect: (value: unknown) => void = () => undefined;
			getInstanceUserInfo.mockImplementationOnce(() =>
				new Promise((resolve) => {
					answerDirect = resolve;
				})
			);
			createInstanceAuthenticationTokens.mockRejectedValueOnce(new Error('proxy down'));
			const withTokens = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });
			await vi.waitFor(() => expect(getInstanceUserInfo).toHaveBeenCalledTimes(1));

			await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL })).rejects.toThrow(
				'proxy down',
			);
			answerDirect(directUser);

			await expect(withTokens).resolves.toBe(directUser);
			expect(authStore.getOperationToken('ins-1')).toBe('setup-token');
		});

		it('does not record its user over a connection that replaced it while it was verifying', async () => {
			let answerDirect: (value: unknown) => void = () => undefined;
			getInstanceUserInfo.mockImplementation((
				{ instanceClient }: { instanceClient: { defaults: { baseURL: string; headers?: Record<string, unknown> } } },
			) =>
				instanceClient.defaults.headers?.Authorization === 'Bearer setup-token'
					? new Promise((resolve) => {
						answerDirect = resolve;
					})
					: Promise.resolve(proxyUser)
			);
			getInstanceClient.mockImplementation((
				{ forceFabricConnect, forceOperationToken }: { forceFabricConnect?: boolean; forceOperationToken?: boolean },
			) => ({
				defaults: {
					baseURL: forceFabricConnect ? PROXY_URL : DIRECT_URL,
					headers: forceOperationToken ? { Authorization: `Bearer ${authStore.getOperationToken('ins-1')}` } : {},
				},
			}));
			const withTokens = authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });
			await new Promise((resolve) => setTimeout(resolve, 0));

			const plain = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: null });
			expect(plain).toBe(proxyUser);
			answerDirect(directUser);

			await expect(withTokens).rejects.toThrow('replaced');
			expect(authStore.getOperationToken('ins-1')).toBeUndefined();
			expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(true);
		});
	});

	it('drops the in-memory token when Fabric Connect is flagged off (e.g. on logout)', async () => {
		getInstanceUserInfo.mockResolvedValue(directUser);
		await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });
		expect(authStore.getOperationToken('ins-1')).toBe('jwt-token');

		authStore.flagForFabricConnect('ins-1', false);

		expect(authStore.getOperationToken('ins-1')).toBeUndefined();
		expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(false);
	});
});

describe('authStore.recoverExpiredOperationToken', () => {
	beforeEach(() => {
		getInstanceClient.mockImplementation(({ forceFabricConnect }: { forceFabricConnect?: boolean }) => ({
			defaults: { baseURL: forceFabricConnect ? PROXY_URL : DIRECT_URL },
		}));
		createInstanceAuthenticationTokens.mockResolvedValue({
			operationToken: 'jwt-token',
			refreshToken: 'refresh-token',
		});
		getInstanceUserInfo.mockResolvedValue(directUser);
	});

	afterEach(() => {
		authStore.flagForFabricConnect('ins-1', false);
		localStorage.clear();
		vi.clearAllMocks();
	});

	// Seeds a direct-mode connection with token 'jwt-token' + refreshToken 'refresh-token'.
	async function seedDirect() {
		await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });
		expect(authStore.getOperationToken('ins-1')).toBe('jwt-token');
	}

	it('returns null and does nothing when the id is not in direct mode', async () => {
		// No entry seeded at all.
		const token = await authStore.recoverExpiredOperationToken('ins-1');
		expect(token).toBeNull();
		expect(refreshInstanceOperationToken).not.toHaveBeenCalled();
		expect(createInstanceAuthenticationTokens).not.toHaveBeenCalled();
	});

	it('exchanges the refresh token for a fresh operation token without hitting the proxy', async () => {
		await seedDirect();
		refreshInstanceOperationToken.mockResolvedValue('refreshed-token');

		const token = await authStore.recoverExpiredOperationToken('ins-1');

		expect(token).toBe('refreshed-token');
		expect(authStore.getOperationToken('ins-1')).toBe('refreshed-token');
		expect(refreshInstanceOperationToken).toHaveBeenCalledTimes(1);
		// The proxy re-mint (create_authentication_tokens) is only the seed call, not a recovery call.
		expect(createInstanceAuthenticationTokens).toHaveBeenCalledTimes(1);
	});

	it('re-mints a fresh pair through the proxy when the refresh token is rejected', async () => {
		await seedDirect();
		refreshInstanceOperationToken.mockRejectedValue(new Error('refresh expired'));
		createInstanceAuthenticationTokens.mockResolvedValue({
			operationToken: 'reminted-token',
			refreshToken: 'new-refresh',
		});

		const token = await authStore.recoverExpiredOperationToken('ins-1');

		expect(token).toBe('reminted-token');
		expect(authStore.getOperationToken('ins-1')).toBe('reminted-token');
		expect(refreshInstanceOperationToken).toHaveBeenCalledTimes(1);
		expect(createInstanceAuthenticationTokens).toHaveBeenCalledTimes(2); // seed + recovery re-mint
	});

	it('returns null and keeps the old token when both refresh and re-mint fail', async () => {
		await seedDirect();
		refreshInstanceOperationToken.mockRejectedValue(new Error('refresh expired'));
		createInstanceAuthenticationTokens.mockRejectedValue(new Error('proxy down'));

		const token = await authStore.recoverExpiredOperationToken('ins-1');

		expect(token).toBeNull();
		expect(authStore.getOperationToken('ins-1')).toBe('jwt-token');
	});

	it('shares one recovery for concurrent callers', async () => {
		await seedDirect();
		refreshInstanceOperationToken.mockResolvedValue('refreshed-token');

		const [a, b] = await Promise.all([
			authStore.recoverExpiredOperationToken('ins-1'),
			authStore.recoverExpiredOperationToken('ins-1'),
		]);

		expect(a).toBe('refreshed-token');
		expect(b).toBe('refreshed-token');
		expect(refreshInstanceOperationToken).toHaveBeenCalledTimes(1);
	});
});

describe('authStore.establishFabricConnectAuth with a read-only (scoped) token', () => {
	const scopedToken = [
		'eyJhbGciOiJSUzI1NiJ9',
		btoa(JSON.stringify({ sub: 'scoped-operation' })).replace(/=+$/, ''),
		'sig',
	]
		.join('.');

	beforeEach(() => {
		getInstanceClient.mockImplementation(({ forceFabricConnect }: { forceFabricConnect?: boolean }) => ({
			defaults: { baseURL: forceFabricConnect ? PROXY_URL : DIRECT_URL },
		}));
		createInstanceAuthenticationTokens.mockResolvedValue({ operationToken: scopedToken });
	});

	afterEach(() => {
		authStore.flagForFabricConnect('ins-1', false);
		localStorage.clear();
		vi.clearAllMocks();
	});

	it('connects directly, like any other token', async () => {
		getInstanceUserInfo.mockResolvedValue(directUser);

		expect(await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL })).toBe(directUser);
		expect(authStore.getOperationToken('ins-1')).toBe(scopedToken);
	});

	it("takes the session's allowlist from the token, since user_info names no role for it", async () => {
		const permission = { super_user: false, operations: ['describe_all', 'read_log'] };
		const withRole = [
			'eyJhbGciOiJSUzI1NiJ9',
			btoa(JSON.stringify({ sub: 'scoped-operation', role: { permission } })),
			'sig',
		]
			.join('.');
		createInstanceAuthenticationTokens.mockResolvedValue({ operationToken: withRole });
		getInstanceUserInfo.mockResolvedValue({ active: true, username: 'fabric-connect:usr-1' });

		const user = await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });

		expect(user.role.permission).toEqual(permission);
		expect((authStore.getConnectionById('ins-1').user as LocalUser | null)?.role.permission).toEqual(permission);
	});

	it('refuses the proxy fallback when the instance is unreachable, since central-manager would refuse it', async () => {
		getInstanceUserInfo.mockRejectedValue(new Error('CORS'));

		await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL }))
			.rejects.toMatchObject({ name: 'DirectConnectionRequiredError' });
		expect(getInstanceUserInfo).toHaveBeenCalledTimes(1);
		expect(authStore.hasResolvedFabricConnect('ins-1')).toBe(false);
	});

	it('refuses the proxy when there is no direct address at all, without blaming the network', async () => {
		await expect(authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: PROXY_URL }))
			.rejects.toMatchObject({ name: 'DirectConnectionRequiredError', message: expect.stringContaining('no address') });
		expect(getInstanceUserInfo).not.toHaveBeenCalled();
	});
});

describe("authStore.recoverExpiredOperationToken on a connection setup's tokens made", () => {
	function tokenFor(username: string, issuedAt = 1) {
		const claims = btoa(JSON.stringify({ username, iat: issuedAt })).replace(/=+$/, '').replace(/\+/g, '-')
			.replace(/\//g, '_');
		return `header.${claims}.signature`;
	}

	beforeEach(() => {
		getInstanceClient.mockImplementation(({ forceFabricConnect }: { forceFabricConnect?: boolean }) => ({
			defaults: { baseURL: forceFabricConnect ? PROXY_URL : DIRECT_URL },
		}));
		getInstanceUserInfo.mockResolvedValue(directUser);
		refreshInstanceOperationToken.mockRejectedValue(new Error('invalid token'));
	});

	afterEach(() => {
		authStore.flagForFabricConnect('ins-1', false);
		localStorage.clear();
		vi.clearAllMocks();
	});

	async function connectWithSetupTokens() {
		const tokens = { operationToken: tokenFor('owner@example.com'), refreshToken: 'setup-refresh' };
		await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL, tokens });
		return tokens.operationToken;
	}

	it('refuses a proxy re-mint that names another user, keeping the token it has', async () => {
		const original = await connectWithSetupTokens();
		createInstanceAuthenticationTokens.mockResolvedValueOnce({ operationToken: tokenFor('alice@example.com') });

		await expect(authStore.recoverExpiredOperationToken('ins-1')).resolves.toBeNull();

		expect(authStore.getOperationToken('ins-1')).toBe(original);
	});

	it('takes a proxy re-mint for its own user, and still refuses another one afterwards', async () => {
		await connectWithSetupTokens();
		const renewed = tokenFor('owner@example.com', 2);
		createInstanceAuthenticationTokens.mockResolvedValueOnce({ operationToken: renewed });

		await expect(authStore.recoverExpiredOperationToken('ins-1')).resolves.toBe(renewed);

		createInstanceAuthenticationTokens.mockResolvedValueOnce({ operationToken: tokenFor('alice@example.com') });
		await expect(authStore.recoverExpiredOperationToken('ins-1')).resolves.toBeNull();
		expect(authStore.getOperationToken('ins-1')).toBe(renewed);
	});

	it('leaves an ordinary connection to re-mint as whichever user the proxy names', async () => {
		createInstanceAuthenticationTokens.mockResolvedValueOnce({ operationToken: tokenFor('HDB_ADMIN') });
		await authStore.establishFabricConnectAuth({ id: 'ins-1', operationsUrl: DIRECT_URL });
		const resolved = tokenFor('owner@example.com');
		createInstanceAuthenticationTokens.mockResolvedValueOnce({ operationToken: resolved });

		await expect(authStore.recoverExpiredOperationToken('ins-1')).resolves.toBe(resolved);
	});
});
