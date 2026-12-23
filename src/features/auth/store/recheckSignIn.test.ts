/** @vitest-environment jsdom */
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedSignInMarkers, storedSignInMarkers } from './signInMarkersTestHelpers';

const CLUSTER_ID = 'clu-one';
const CLUSTER_URL = 'https://one.example.com:9925/';
const BASIC_AUTH = { username: 'bob', password: 'first' };

type Answer = number | 'ERR_NETWORK';
/** What the instance answers each operation; `user_info` is the recheck. */
let answers: Record<string, Answer>;
let sent: string[];
/** Runs while the recheck is out. */
let duringRecheck: () => void;

const axiosAdapter = axios.defaults.adapter;

async function instance(config: InternalAxiosRequestConfig) {
	const { operation } = JSON.parse(config.data as string) as { operation: string };
	sent.push(operation);
	if (operation === 'user_info') {
		await Promise.resolve();
		duringRecheck();
	}
	const answer = answers[operation];
	if (answer === 200) {
		return { status: 200, statusText: 'OK', data: { username: 'bob' }, headers: {}, config };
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
	const client = getInstanceClient({ id });
	return { authStore, listUsers: () => client.post('/', { operation: 'list_users' }) };
}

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

			// And the next 401 asks again.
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

	it('asks nothing once the entity is on Fabric Connect', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		authStore.flagForFabricConnect(CLUSTER_ID, true);

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
		await settled();

		expect(sent).toEqual(['list_users']);
		expect(authStore.checkForFabricConnect(CLUSTER_ID)).toBe(true);
	});

	it("leaves the app's own sign-in, which no instance answers for", async () => {
		const { authStore, listUsers } = await signedIn({ id: 'OverallAppSignIn', basicAuth: false });

		await expect(listUsers()).rejects.toMatchObject({ response: { status: 401 } });
		await settled();

		expect(sent).toEqual(['list_users']);
		expect(authStore.getConnectionById('OverallAppSignIn').user).toEqual({ username: 'bob' });
	});

	it('does not reject when the stored credential is unreadable', async () => {
		const { authStore, listUsers } = await signedIn();
		localStorage.setItem(`Studio:BasicAuth:${CLUSTER_ID}`, 'not base64!');

		await expect(authStore.recheckSignIn(CLUSTER_ID)).resolves.toBeUndefined();
		await expect(listUsers()).rejects.toThrow();

		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'bob' });
	});
});

describe('a sign-in made while the last one is being asked about', () => {
	it('is kept when made in this tab', async () => {
		const { authStore, listUsers } = await signedIn({ basicAuth: false });
		duringRecheck = () => authStore.setUserForIdAndKey(CLUSTER_ID, CLUSTER_URL, { username: 'alice' } as never);

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'alice' });
	});

	it('is kept when another tab stored a new credential', async () => {
		const { authStore, listUsers } = await signedIn();
		const replaced = { ...BASIC_AUTH, password: 'second', url: CLUSTER_URL };
		duringRecheck = () => localStorage.setItem(`Studio:BasicAuth:${CLUSTER_ID}`, btoa(JSON.stringify(replaced)));

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual({ username: 'bob', password: 'second' });
		expect(storedSignInMarkers()).toEqual({ [CLUSTER_ID]: CLUSTER_URL });
	});

	it('is kept when another tab signed in at another URL', async () => {
		const { listUsers } = await signedIn({ basicAuth: false });
		const moved = { [CLUSTER_ID]: 'https://moved.example.com:9925/' };
		seedSignInMarkers(moved);

		await expect(listUsers()).rejects.toThrow();
		await settled();

		expect(sent).toEqual(['list_users', 'user_info']);
		expect(storedSignInMarkers()).toEqual(moved);
	});
});
