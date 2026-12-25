/** @vitest-environment jsdom */
import { authStore, EntityIds } from '@/features/auth/store/authStore';
import type { LocalUser } from '@/integrations/api/api.patch';
import { markRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import { defaultOptions } from '@/react-query/queryClient';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { downloadComponentArchive, fetchComponentArchive, useDownloadApplicationMutation } from './packageComponent';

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
const GZIP_BYTES = new Uint8Array([0x1f, 0x8b, 1, 2]);
const archiveAnswer = () => new Response(GZIP_BYTES, { headers: { 'content-type': 'application/gzip' } });
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

const sentAs = () => fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'));

function signInFromAnotherTab() {
	localStorage.setItem(`Studio:BasicAuth:${ID}`, btoa(JSON.stringify({ username: 'bo', password: 'pw', url: URL })));
	localStorage.removeItem(`Studio:FabricConnect:${ID}`);
	expect(authStore.checkForBasicAuth(ID)?.username).toBe('bo');
	expect(authStore.checkForFabricConnect(ID)).toBe(false);
}

/** Before the storage event arrives. */
function signOutFromAnotherTab() {
	const epoch = authStore.getExplorerAuthEpoch(ID);
	localStorage.setItem('Studio:ExplorerAuthEpoch', JSON.stringify({ [ID]: epoch + 1 }));
	expect(authStore.getExplorerAuthEpoch(ID)).toBe(epoch + 1);
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const goDown = () => markRestarting([ID], { reach: 'down', ttlMs: 60_000 });

beforeEach(async () => {
	mocks.createInstanceAuthenticationTokens.mockResolvedValue({ operationToken: 'first', refreshToken: 'refresh' });
	mocks.getInstanceUserInfo.mockResolvedValue({ username: 'ana' } as LocalUser);
	mocks.refreshInstanceOperationToken.mockResolvedValue('second');
	fetchMock = vi.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response('', { status: 401 }))
		.mockImplementation(async () => archiveAnswer());
	authStore.flagForFabricConnect(ID, true);
	authStore.setUserForIdAndKey(ID, URL, await authStore.establishFabricConnectAuth({ id: ID, operationsUrl: URL }));
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	authStore.signOutAllLocally();
	resetRestartTracker();
	localStorage.clear();
	onlineManager.setOnline(true);
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

const requests = [
	['a download', downloadComponentArchive],
	["deploy's read", fetchComponentArchive],
] as const;

it.each(requests)('replays %s with the recovered token', async (_what, request) => {
	const saved = await request(archive);

	expect(saved.size).toBe(GZIP_BYTES.length);
	expect(sentAs()).toEqual(['Bearer first', 'Bearer second']);
});

// The connection generation is this tab's own, so it doesn't move for another tab's sign-in.
it.each(requests)('does not replay %s with a credential another tab stored meanwhile', async (_what, request) => {
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		signInFromAnotherTab();
		return 'second';
	});

	await expect(request(archive)).rejects.toThrow("Harper couldn't package web (status 401).");
	expect(sentAs()).toEqual(['Bearer first']);
});

it.each(requests)('does not replay %s after a sign-out during the recovery', async (_what, request) => {
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		authStore.signOutLocally(ID);
		return 'second';
	});

	await expect(request(archive)).rejects.toThrow('status 401');
	expect(sentAs()).toEqual(['Bearer first']);
});

it.each(requests)('holds the replay of %s for a restart that began during the recovery', async (_what, request) => {
	let release: (() => void) | undefined;
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		release = goDown();
		return 'second';
	});
	const saved = request(archive);
	await vi.waitFor(() => expect(release).toBeDefined());
	await nextTask();
	expect(sentAs()).toEqual(['Bearer first']);

	release!();

	await saved;
	expect(sentAs()).toEqual(['Bearer first', 'Bearer second']);
});

it('drops a replay held for a restart after a sign-out', async () => {
	let release: (() => void) | undefined;
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		release = goDown();
		return 'second';
	});
	const rejected = expect(downloadComponentArchive(archive)).rejects.toThrow('status 401');
	await vi.waitFor(() => expect(release).toBeDefined());
	await nextTask();

	signOutFromAnotherTab();
	release!();

	await rejected;
	expect(sentAs()).toEqual(['Bearer first']);
});

it.each([
	['a token', () => {}, 'Bearer first'],
	['a password', () => {
		authStore.flagForBasicAuth(ID, { username: 'ana', password: 'pw', url: URL });
		authStore.flagForFabricConnect(ID, false);
	}, `Basic ${btoa('ana:pw')}`],
])('sends a download held for a restart as whoever asked for it with %s', async (_what, signIn, expected) => {
	fetchMock.mockReset().mockImplementation(async () => archiveAnswer());
	signIn();
	const release = goDown();
	const download = downloadComponentArchive(archive);
	await nextTask();
	signInFromAnotherTab();
	expect(fetchMock).not.toHaveBeenCalled();

	release();

	await download;
	expect(sentAs()).toEqual([expected]);
});

it('sends nothing for a download cancelled during a restart', async () => {
	const release = goDown();
	const cancellation = new AbortController();
	const rejected = expect(downloadComponentArchive({ ...archive, signal: cancellation.signal }))
		.rejects.toMatchObject({ name: 'AbortError' });
	await nextTask();

	cancellation.abort();
	await rejected;
	release();
	await nextTask();
	expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
	['a sign-out of the instance', () => authStore.signOutLocally(ID)],
	['this tab hearing of another signing out of the app', () => authStore.forgetAppSignInEndedElsewhere()],
	['another tab signing out of the instance', () => signOutFromAnotherTab()],
])('drops a download held for a restart after %s', async (_what, end) => {
	authStore.flagForBasicAuth(ID, { username: 'ana', password: 'pw', url: URL });
	authStore.flagForFabricConnect(ID, false);
	const release = goDown();
	const download = downloadComponentArchive(archive);
	const rejected = expect(download).rejects.toThrow('the connection changed');
	await nextTask();

	end();
	release();

	await rejected;
	expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
	['direct', undefined],
	['Fabric Connect', { post: vi.fn(async () => ({ data: { payload: btoa('archive') } })) }],
])('sends a %s download at the click while the browser says it is offline, not later', async (_what, client) => {
	fetchMock.mockReset().mockImplementation(async () => archiveAnswer());
	onlineManager.setOnline(false);
	const { result } = renderHook(() => useDownloadApplicationMutation(), {
		wrapper: ({ children }: PropsWithChildren) =>
			createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions }) }, children),
	});

	const saved = await result.current.mutateAsync({
		project: 'web',
		skipNodeModules: true,
		entityId: ID,
		proxiedClient: client as never,
	});

	expect(saved.type).toBe('application/gzip');
	expect(client ? client.post : fetchMock).toHaveBeenCalledOnce();
});
