/** @vitest-environment jsdom */
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedSignInMarkers, storedSignInMarkers } from './signInMarkersTestHelpers';

const CLUSTER_ID = 'clu-one';
const CLUSTER_URL = 'https://one.example.com:9925/';
const MOVED_URL = 'https://moved.example.com:9925/';
const BASIC_AUTH = { username: 'bob', password: 'first' };
const ALICE = { username: 'alice', password: 'pw' };

type Answer = number | 'ERR_NETWORK';
/** `user_info` is the recheck. */
let answers: Record<string, Answer>;
let sent: string[];
let duringRecheck: () => unknown;

const axiosAdapter = axios.defaults.adapter;

async function instance(config: InternalAxiosRequestConfig) {
	const { operation } = JSON.parse(config.data as string) as { operation: string };
	sent.push(operation);
	if (operation === 'user_info') {
		await Promise.resolve();
		await duringRecheck();
	}
	const answer = config.auth?.username === ALICE.username ? 200 : answers[operation];
	if (answer === 200) {
		const data = { username: config.auth?.username ?? 'bob' };
		return { status: 200, statusText: 'OK', data, headers: {}, config };
	}
	const response = answer === 'ERR_NETWORK'
		? undefined
		: { status: answer, statusText: String(answer), data: {}, headers: {}, config };
	throw new AxiosError(`answered ${answer}`, answer === 'ERR_NETWORK' ? answer : undefined, config, {}, response);
}

/** A fresh page signed into the cluster as bob, and the client a page mounted there holds. */
async function signedIn({ basicAuth = true, id = CLUSTER_ID } = {}) {
	vi.resetModules();
	const [{ authStore }, { getInstanceClient }] = await Promise.all([
		import('./authStore'),
		import('@/config/getInstanceClient'),
	]);
	if (basicAuth) {
		authStore.flagForBasicAuth(id, { ...BASIC_AUTH, url: CLUSTER_URL });
	}
	authStore.setUserForIdAndKey(id, CLUSTER_URL, { username: 'bob' } as never);
	const listUsersOn = (client: ReturnType<typeof getInstanceClient>) => client.post('/', { operation: 'list_users' });
	const client = getInstanceClient({ id });
	return { authStore, getInstanceClient, listUsersOn, listUsers: () => listUsersOn(client) };
}

const storeInAnotherTab = (credential: object) =>
	localStorage.setItem(`Studio:BasicAuth:${CLUSTER_ID}`, btoa(JSON.stringify(credential)));

/** Long enough for a recheck to have been sent, answered and acted on. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
	localStorage.clear();
	sent = [];
	answers = { list_users: 401, user_info: 401 };
	duringRecheck = () => undefined;
	axios.defaults.adapter = instance;
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	axios.defaults.adapter = axiosAdapter;
	vi.restoreAllMocks();
});

describe('a 401 answered to a direct instance sign-in', () => {
	it.each([{ basicAuth: true }, { basicAuth: false }])(
		'forgets the sign-in when the instance refuses it too (basic auth: $basicAuth)',
		async ({ basicAuth }) => {
			const { authStore, listUsers } = await signedIn({ basicAuth });

			await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
			await settled();

			expect(sent).toEqual(['list_users', 'user_info']);
			expect(authStore.isKnownSignedOut(CLUSTER_ID)).toBe(true);
			expect(authStore.checkForBasicAuth(CLUSTER_ID)).toBeUndefined();
			expect(storedSignInMarkers()).toEqual({});
		},
	);

	it.each<Answer>([200, 403, 503, 'ERR_NETWORK'])(
		'keeps the sign-in when asking who is signed in answers %s',
		async (answer) => {
			answers.user_info = answer;
			const { authStore, listUsers } = await signedIn();

			await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
			await settled();

			// Once: a 503 is not retried.
			expect(sent).toEqual(['list_users', 'user_info']);
			expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'bob' });
			expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(BASIC_AUTH);

			answers.user_info = 401;
			await expect(listUsers()).rejects.toThrow();
			await settled();
			expect(authStore.isKnownSignedOut(CLUSTER_ID)).toBe(true);
		},
	);

	it('says nothing for any other status', async () => {
		answers.list_users = 403;
		const { listUsers } = await signedIn();

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 403 } });
		await settled();

		expect(sent).toEqual(['list_users']);
	});

	it('asks once for requests refused together', async () => {
		const { listUsers } = await signedIn();

		await Promise.allSettled([listUsers(), listUsers(), listUsers()]);
		await settled();

		expect(sent.filter((operation) => operation === 'user_info')).toHaveLength(1);
	});

	it('asks nothing while no one is signed in, so a refused sign-in stays a failed sign-in', async () => {
		const { authStore, listUsers } = await signedIn();
		authStore.signOutLocally(CLUSTER_ID);

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
		await settled();

		expect(sent).toEqual(['list_users']);
	});

	it('asks nothing more while a page load is asking', async () => {
		const { authStore } = await signedIn({ basicAuth: false });
		vi.resetModules();
		const { authStore: reloaded } = await import('./authStore');
		expect(reloaded).not.toBe(authStore);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);

		reloaded.startSignInCheck(CLUSTER_ID);
		await settled();

		expect(sent).toEqual(['user_info']);
		expect(reloaded.isKnownSignedOut(CLUSTER_ID)).toBe(true);
	});

	it("leaves the app's own sign-in, which no instance answers for", async () => {
		const { authStore, listUsers } = await signedIn({ id: 'OverallAppSignIn', basicAuth: false });

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
		await settled();

		expect(sent).toEqual(['list_users']);
		expect(authStore.getConnectionById('OverallAppSignIn').user).toEqual({ username: 'bob' });
	});

	it('still asks, and drops the credential, once the stored one is unreadable', async () => {
		const { authStore, listUsers } = await signedIn();
		localStorage.setItem(`Studio:BasicAuth:${CLUSTER_ID}`, 'not base64!');

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
		await settled();

		expect(sent).toEqual(['list_users', 'user_info']);
		expect(authStore.isKnownSignedOut(CLUSTER_ID)).toBe(true);
		expect(localStorage.getItem(`Studio:BasicAuth:${CLUSTER_ID}`)).toBeNull();
	});

	it('ends when storage cannot be read', async () => {
		const { authStore, getInstanceClient } = await signedIn({ basicAuth: false });
		const client = getInstanceClient({ id: CLUSTER_ID });
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new DOMException('denied', 'SecurityError');
		});

		await authStore.recheckSignIn(CLUSTER_ID, client, authStore.getSignInRevision(CLUSTER_ID));

		expect(authStore.getConnectionById(CLUSTER_ID).user).toBeNull();
	});
});

describe("a 401 to a client that is not on this tab's sign-in", () => {
	it('asks nothing for one built before the sign-in, as a cluster card is', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		authStore.flagForFabricConnect(CLUSTER_ID, true);
		authStore.setUserForIdAndKey(CLUSTER_ID, CLUSTER_URL, { username: 'HDB_ADMIN' } as never);

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
		await settled();

		expect(sent).toEqual(['list_users']);
		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'HDB_ADMIN' });
	});

	it.each([
		['for another URL', { operationsUrl: MOVED_URL }],
		['opted out of Fabric Connect', { disableFabricConnect: true }],
	])('asks nothing for one %s', async (_name, options) => {
		const { getInstanceClient, listUsersOn } = await signedIn({ basicAuth: false });

		await expect(listUsersOn(getInstanceClient({ id: CLUSTER_ID, ...options }))).rejects.toThrow();
		await settled();

		expect(sent).toEqual(['list_users']);
	});
});

describe('a client whose caller set its own credential', () => {
	it('says nothing about the sign-in when that is refused', async () => {
		const { getInstanceClient, listUsersOn } = await signedIn();
		const client = getInstanceClient({ id: CLUSTER_ID });
		client.defaults.auth = { username: 'bob', password: 'mistyped' };

		await expect(listUsersOn(client)).rejects.toThrow();
		await settled();

		expect(sent).toEqual(['list_users']);
	});
});

describe('a sign-in replaced while the last one is being asked about', () => {
	it('is kept when made in this tab', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		duringRecheck = () => authStore.setUserForIdAndKey(CLUSTER_ID, CLUSTER_URL, { username: 'alice' } as never);

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'alice' });
	});

	it('does not keep a dead one that replaced it from being asked about', async () => {
		const { authStore, getInstanceClient, listUsers, listUsersOn } = await signedIn();
		let answerFirst = () => {};
		duringRecheck = () => new Promise<void>((resolve) => (answerFirst = resolve));
		await expect(listUsers()).rejects.toThrow();
		await settled();
		authStore.signOutLocally(CLUSTER_ID);
		authStore.flagForBasicAuth(CLUSTER_ID, { ...BASIC_AUTH, url: CLUSTER_URL });
		authStore.setUserForIdAndKey(CLUSTER_ID, CLUSTER_URL, { username: 'bob' } as never);

		duringRecheck = () => undefined;
		await expect(listUsersOn(getInstanceClient({ id: CLUSTER_ID }))).rejects.toThrow();
		await settled();

		expect(authStore.isKnownSignedOut(CLUSTER_ID)).toBe(true);
		answerFirst();
	});

	it('does not end a sign-in attempt begun after signing out', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		let attemptedAt: number | undefined;
		duringRecheck = () => {
			authStore.signOutLocally(CLUSTER_ID);
			attemptedAt = authStore.getSignOutGeneration(CLUSTER_ID);
		};

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getSignOutGeneration(CLUSTER_ID)).toBe(attemptedAt);
	});
});

describe('a refused sign-in another tab has since replaced', () => {
	it.each([
		['another user', () => storeInAnotherTab({ ...ALICE, url: CLUSTER_URL }), CLUSTER_URL],
		[
			'a sign-in at another URL',
			() => {
				storeInAnotherTab({ ...ALICE, url: MOVED_URL });
				seedSignInMarkers({ [CLUSTER_ID]: MOVED_URL });
			},
			MOVED_URL,
		],
	])('ends here only, and the stored one is checked: %s', async (_name, signInElsewhere, url) => {
		const { authStore, listUsers } = await signedIn();
		signInElsewhere();

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID)).toEqual({ isLoading: false, user: null });
		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(ALICE);
		expect(storedSignInMarkers()).toEqual({ [CLUSTER_ID]: url });

		authStore.startSignInCheck(CLUSTER_ID);
		await vi.waitFor(() => expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'alice' }));
		expect(authStore.getOperationsUrl(CLUSTER_ID)).toBe(url);
	});

	it('leaves the one that replaced it when a late request on the old one is refused', async () => {
		const { authStore, listUsers } = await signedIn();
		storeInAnotherTab({ ...ALICE, url: CLUSTER_URL });
		await expect(listUsers()).rejects.toThrow();
		await settled();
		authStore.startSignInCheck(CLUSTER_ID);
		await vi.waitFor(() => expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'alice' }));

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'alice' });
	});

	it('is kept when only its password has changed since', async () => {
		const { authStore, listUsers } = await signedIn();
		duringRecheck = () => storeInAnotherTab({ ...BASIC_AUTH, password: 'second', url: CLUSTER_URL });

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'bob' });
		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual({ username: 'bob', password: 'second' });
	});

	it('ends here only when both are cookie sign-ins, at different URLs', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		seedSignInMarkers({ [CLUSTER_ID]: MOVED_URL });

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID)).toEqual({ isLoading: false, user: null });
		expect(storedSignInMarkers()).toEqual({ [CLUSTER_ID]: MOVED_URL });
	});

	it('ends here only when the other tab connected through Fabric Connect', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		localStorage.setItem(`Studio:FabricConnect:${CLUSTER_ID}`, 'true');

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID)).toEqual({ isLoading: false, user: null });
		expect(authStore.checkForFabricConnect(CLUSTER_ID)).toBe(true);
		expect(storedSignInMarkers()).toEqual({ [CLUSTER_ID]: CLUSTER_URL });
	});

	it('drops what it had read before the stored one is checked', async () => {
		const { authStore, listUsers } = await signedIn();
		const { queryClient } = await import('@/react-query/queryClient');
		storeInAnotherTab({ ...ALICE, url: CLUSTER_URL });
		await expect(listUsers()).rejects.toThrow();
		await settled();
		queryClient.setQueryData(['list_users', CLUSTER_ID], 'read as bob');

		authStore.startSignInCheck(CLUSTER_ID);

		expect(queryClient.getQueryData(['list_users', CLUSTER_ID])).toBeUndefined();
	});
});
