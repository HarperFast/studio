/** @vitest-environment jsdom */
/** The replay after an expired token, against the real auth store and connection resolver. */
import { authStore, EntityIds } from '@/features/auth/store/authStore';
import type { LocalUser } from '@/integrations/api/api.patch';
import { markRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { downloadComponentArchive, fetchComponentArchive, SignInChangedError } from './packageComponent';

const mocks = vi.hoisted(() => ({
	createInstanceAuthenticationTokens: vi.fn(),
	refreshInstanceOperationToken: vi.fn(),
	getInstanceUserInfo: vi.fn(),
}));
vi.mock('@/integrations/api/instance/auth/createInstanceAuthenticationTokens', () => mocks);
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => mocks);

const ID = 'ins-replay' as EntityIds;
const URL = 'https://ins-replay.example.com:9925/';
const archive = { connection: { id: ID }, project: 'web', skipNodeModules: true };
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

const sentAs = () => fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'));

/** What a Basic sign-in in another tab changes here: storage, as `flagForBasicAuth` and `flagForFabricConnect` write it. */
function signInFromAnotherTab() {
	localStorage.setItem(`Studio:BasicAuth:${ID}`, btoa(JSON.stringify({ username: 'bo', password: 'pw', url: URL })));
	localStorage.removeItem(`Studio:FabricConnect:${ID}`);
	expect(authStore.checkForBasicAuth(ID)?.username).toBe('bo');
	expect(authStore.checkForFabricConnect(ID)).toBe(false);
}

beforeEach(async () => {
	mocks.createInstanceAuthenticationTokens.mockResolvedValue({ operationToken: 'first', refreshToken: 'refresh' });
	mocks.getInstanceUserInfo.mockResolvedValue({ username: 'ana' } as LocalUser);
	mocks.refreshInstanceOperationToken.mockResolvedValue('second');
	fetchMock = vi.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response('', { status: 401 }))
		.mockImplementation(async () => new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } }));
	authStore.flagForFabricConnect(ID, true);
	authStore.setUserForIdAndKey(ID, URL, await authStore.establishFabricConnectAuth({ id: ID, operationsUrl: URL }));
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	authStore.signOutAllLocally();
	resetRestartTracker();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it('replays a download with the recovered token', async () => {
	const saved = await downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) });

	expect(await saved?.text()).toBe('gzip-bytes');
	expect(sentAs()).toEqual(['Bearer first', 'Bearer second']);
});

it('does not replay a download as someone who signed in from another tab meanwhile', async () => {
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		signInFromAnotherTab();
		return 'second';
	});

	await expect(downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) }))
		.rejects.toBeInstanceOf(SignInChangedError);
	expect(sentAs()).toEqual(['Bearer first']);
});

it("does not replay deploy's read with a credential another tab stored meanwhile", async () => {
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		signInFromAnotherTab();
		return 'second';
	});

	await expect(fetchComponentArchive(archive)).rejects.toThrow("Harper couldn't package web (status 401).");
	expect(sentAs()).toEqual(['Bearer first']);
});

it('waits for a restart that began during the recovery before replaying', async () => {
	let release = () => {};
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		release = markRestarting([ID], { reach: 'down', ttlMs: 60_000 });
		return 'second';
	});
	const download = downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) });
	await vi.waitFor(() => expect(authStore.getOperationToken(ID)).toBe('second'));
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(sentAs()).toEqual(['Bearer first']);

	release();

	expect(await (await download)?.text()).toBe('gzip-bytes');
	expect(sentAs()).toEqual(['Bearer first', 'Bearer second']);
});
