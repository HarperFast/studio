/** @vitest-environment jsdom */
/** Requests sent late or again, against the real auth store, connection resolver and instance client. */
import { getInstanceClient } from '@/config/getInstanceClient';
import { authStore, EntityIds } from '@/features/auth/store/authStore';
import type { LocalUser } from '@/integrations/api/api.patch';
import { markRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	downloadComponentArchive,
	fetchComponentArchive,
	SignInChangedError,
	usePackageComponentMutation,
} from './packageComponent';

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

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const signOutHere = () => authStore.signOutLocally(ID);
const goDown = () => markRestarting([ID], { reach: 'down', ttlMs: 60_000 });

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

it('reports a sign-out during the recovery as one, not as the expired token', async () => {
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		signOutHere();
		return 'second';
	});

	await expect(downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) }))
		.rejects.toBeInstanceOf(SignInChangedError);
	expect(sentAs()).toEqual(['Bearer first']);
});

it('refuses a replay whose sign-in ended without waiting for a restart', async () => {
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		signInFromAnotherTab();
		goDown();
		return 'second';
	});

	await expect(downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) }))
		.rejects.toBeInstanceOf(SignInChangedError);
});

it('recovers no token for a sign-in that ended before the refusal, even while the instance is down', async () => {
	fetchMock.mockReset().mockImplementation(async () => {
		signInFromAnotherTab();
		goDown();
		return new Response('', { status: 401 });
	});

	await expect(downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) }))
		.rejects.toBeInstanceOf(SignInChangedError);
	expect(mocks.refreshInstanceOperationToken).not.toHaveBeenCalled();
});

it('recovers the token only once an instance that went down with the request is back', async () => {
	let release = () => {};
	fetchMock.mockReset()
		.mockImplementationOnce(async () => {
			release = goDown();
			return new Response('', { status: 401 });
		})
		.mockImplementation(async () => new Response('gzip-bytes', { headers: { 'content-type': 'application/gzip' } }));
	const download = downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) });
	await vi.waitFor(() => expect(sentAs()).toEqual(['Bearer first']));
	await nextTask();
	expect(mocks.refreshInstanceOperationToken).not.toHaveBeenCalled();

	release();

	expect(await (await download)?.text()).toBe('gzip-bytes');
	expect(sentAs()).toEqual(['Bearer first', 'Bearer second']);
});

it('recovers no token for a sign-in that ends while a restart holds the recovery', async () => {
	let release = () => {};
	fetchMock.mockReset().mockImplementation(async () => {
		release = goDown();
		return new Response('', { status: 401 });
	});
	const download = downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) });
	const rejected = expect(download).rejects.toBeInstanceOf(SignInChangedError);
	await vi.waitFor(() => expect(sentAs()).toEqual(['Bearer first']));
	await nextTask();

	signInFromAnotherTab();
	release();

	await rejected;
	expect(mocks.refreshInstanceOperationToken).not.toHaveBeenCalled();
});

it.each([401, 403])('reports a sign-out while the request is out as one, not as the %i it caused', async (status) => {
	authStore.flagForBasicAuth(ID, { username: 'ana', password: 'pw', url: URL });
	authStore.flagForFabricConnect(ID, false);
	fetchMock.mockReset().mockImplementation(async () => {
		signOutHere();
		return new Response('{"error":"Login failed"}', { status });
	});

	await expect(downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) }))
		.rejects.toBeInstanceOf(SignInChangedError);
	expect(sentAs()).toEqual([`Basic ${btoa('ana:pw')}`]);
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

it('does not replay once the sign-in ends during that wait', async () => {
	let release = () => {};
	mocks.refreshInstanceOperationToken.mockImplementation(async () => {
		release = goDown();
		return 'second';
	});
	const download = downloadComponentArchive({ ...archive, isSignInCurrent: authStore.captureSignIn(ID) });
	const rejected = expect(download).rejects.toBeInstanceOf(SignInChangedError);
	await vi.waitFor(() => expect(authStore.getOperationToken(ID)).toBe('second'));
	await nextTask();

	signInFromAnotherTab();
	release();

	await rejected;
	expect(sentAs()).toEqual(['Bearer first']);
});

describe('the buffered download', () => {
	function packageBuffered(answer: (sent: number, config: InternalAxiosRequestConfig) => void = () => {}) {
		const sent: unknown[] = [];
		const instanceClient = getInstanceClient({ id: ID });
		instanceClient.defaults.adapter = async (config) => {
			sent.push(config.headers.get('Authorization'));
			answer(sent.length, config);
			return { status: 200, statusText: '', headers: {}, config, data: { payload: String(config.data) } };
		};
		const { result } = renderHook(() => usePackageComponentMutation(), {
			wrapper: ({ children }: PropsWithChildren) =>
				createElement(QueryClientProvider, { client: new QueryClient() }, children),
		});
		const packaged = result.current.mutateAsync({
			project: 'web',
			skipNodeModules: true,
			instanceClient,
			isSignInCurrent: authStore.captureSignIn(ID),
		});
		packaged.catch(() => {});
		return { sent, packaged };
	}

	const expireFirst = (sent: number, config: InternalAxiosRequestConfig) => {
		if (sent === 1) {
			const response = { status: 401, statusText: '', headers: {}, config, data: '' };
			throw new AxiosError('Request failed with status code 401', undefined, config, undefined, response);
		}
	};

	it('leaves as soon as the sign-in is checked, without waiting for a cookie first', async () => {
		const cookieStore = { get: vi.fn(async () => null) };
		vi.stubGlobal('cookieStore', cookieStore);
		const send = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
		const instanceClient = getInstanceClient({ id: ID });
		instanceClient.defaults.baseURL = location.origin;
		const { result } = renderHook(() => usePackageComponentMutation(), {
			wrapper: ({ children }: PropsWithChildren) =>
				createElement(QueryClientProvider, { client: new QueryClient() }, children),
		});

		void result.current.mutateAsync({ project: 'web', instanceClient, isSignInCurrent: () => true });

		await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
		expect(cookieStore.get).not.toHaveBeenCalled();
		send.mockRestore();
	});

	it('sends the same JSON again with the recovered token', async () => {
		const { sent, packaged } = packageBuffered(expireFirst);

		expect(JSON.parse((await packaged).payload)).toEqual({
			operation: 'package_component',
			project: 'web',
			skip_node_modules: true,
		});
		expect(sent).toEqual(['Bearer first', 'Bearer second']);
	});

	it.each([
		['another tab', signInFromAnotherTab],
		['this tab', signOutHere],
	])('is not sent again when the sign-in ends in %s during the recovery', async (_where, end) => {
		mocks.refreshInstanceOperationToken.mockImplementation(async () => {
			end();
			return 'second';
		});
		const { sent, packaged } = packageBuffered(expireFirst);

		await expect(packaged).rejects.toBeInstanceOf(SignInChangedError);
		expect(sent).toEqual(['Bearer first']);
	});

	it('reports a sign-out while the request was out as one, not as the 403 it got', async () => {
		const { packaged } = packageBuffered((_sent, config) => {
			signOutHere();
			const response = { status: 403, statusText: '', headers: {}, config, data: { error: 'No role' } };
			throw new AxiosError('Request failed with status code 403', undefined, config, undefined, response);
		});

		await expect(packaged).rejects.toBeInstanceOf(SignInChangedError);
	});

	it('keeps the refusal of a sign-in that is still current', async () => {
		mocks.refreshInstanceOperationToken.mockRejectedValue(new Error('refused'));
		mocks.createInstanceAuthenticationTokens.mockRejectedValue(new Error('refused'));
		const { packaged } = packageBuffered(expireFirst);

		await expect(packaged).rejects.toMatchObject({ response: { status: 401 } });
	});

	it('waits for a restarting instance', async () => {
		const release = goDown();
		const { sent, packaged } = packageBuffered();
		await nextTask();
		expect(sent).toEqual([]);

		release();

		await packaged;
		expect(sent).toEqual(['Bearer first']);
	});

	it.each([
		['another tab', signInFromAnotherTab],
		['this tab', signOutHere],
	])('is not sent when the sign-in ends in %s while a restart holds it', async (_where, end) => {
		const release = goDown();
		const { sent, packaged } = packageBuffered();
		await nextTask();

		end();
		release();

		await expect(packaged).rejects.toBeInstanceOf(SignInChangedError);
		expect(sent).toEqual([]);
	});
});
