/** @vitest-environment jsdom */
import { getInstanceClient } from '@/config/getInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { onAlterUser } from '@/integrations/api/instance/auth/alterUser';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUSTER_ID = 'clu-one';
const CLUSTER_URL = 'https://one.example.com:9925/';
const FIRST = { username: 'bob', password: 'first' };
const SECOND = { username: 'bob', password: 'second' };

const axiosAdapter = axios.defaults.adapter;
/** The instance's password for bob, and what it runs between applying a new one and answering. */
let password: string;
let beforeAnswer: () => unknown;
let sent: string[];

async function instance(config: InternalAxiosRequestConfig) {
	const body = JSON.parse(config.data as string) as { operation: string; username?: string; password?: string };
	sent.push(body.operation);
	const respond = (status: number) => ({ status, statusText: String(status), data: {}, headers: {}, config });
	if (config.auth?.password !== password) {
		throw new AxiosError('refused', undefined, config, {}, respond(401));
	}
	if (body.operation === 'alter_user') {
		if (body.username === 'bob' && body.password) {
			password = body.password;
		}
		await beforeAnswer();
	}
	return respond(200);
}

const alterUser = (change: { username: string; password?: string; role?: string }) =>
	onAlterUser({ ...change, entityId: CLUSTER_ID, instanceClient: getInstanceClient({ id: CLUSTER_ID }) });
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
	localStorage.clear();
	password = FIRST.password;
	beforeAnswer = () => undefined;
	sent = [];
	axios.defaults.adapter = instance;
	authStore.flagForBasicAuth(CLUSTER_ID, { ...FIRST, url: CLUSTER_URL });
	authStore.setUserForIdAndKey(CLUSTER_ID, CLUSTER_URL, { username: 'bob' } as never);
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	axios.defaults.adapter = axiosAdapter;
	vi.restoreAllMocks();
});

describe('changing the password a direct sign-in sends (#2117)', () => {
	it('stores the new one for the same URL, so the next request is accepted', async () => {
		await alterUser({ username: 'bob', password: 'second' });

		expect(authStore.basicAuthFor(CLUSTER_ID, CLUSTER_URL, { unscoped: 'withhold' })).toEqual(SECOND);
		await expect(getInstanceClient({ id: CLUSTER_ID }).post('/', { operation: 'list_users' })).resolves.toBeTruthy();
	});

	it('is not taken for a refused sign-in by a poll that lands before the change is answered', async () => {
		const client = getInstanceClient({ id: CLUSTER_ID });
		beforeAnswer = async () => {
			await expect(client.post('/', { operation: 'list_users' })).rejects.toThrow();
			await settled();
		};

		await alterUser({ username: 'bob', password: 'second' });
		await settled();

		expect(sent).toEqual(['alter_user', 'list_users', 'user_info']);
		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'bob' });
		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(SECOND);
	});

	it('is not taken for a refused sign-in by a recheck already out when it was sent', async () => {
		const client = getInstanceClient({ id: CLUSTER_ID });
		const reach = axios.defaults.adapter as typeof instance;
		let alter: Promise<unknown> | undefined;
		let answerChange = () => {};
		client.defaults.adapter = async (config) => {
			if (alter) {
				return reach(config);
			}
			if (config.data.includes('user_info')) {
				beforeAnswer = () => new Promise<void>((resolve) => (answerChange = resolve));
				alter = alterUser({ username: 'bob', password: 'second' });
				await settled();
				return reach(config);
			}
			throw new AxiosError('refused', undefined, config, {}, {
				status: 401,
				statusText: '',
				data: {},
				headers: {},
				config,
			});
		};

		await expect(client.post('/', { operation: 'some_component' })).rejects.toThrow();
		await vi.waitFor(() => expect(sent).toEqual(['alter_user', 'user_info']));
		await settled();
		answerChange();
		await alter;
		await settled();

		expect(authStore.getConnectionById(CLUSTER_ID).user).toEqual({ username: 'bob' });
		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(SECOND);
	});

	it.each(['pässword', 'пароль-€-🔑'])('keeps one outside ASCII or Latin-1: %s', async (chosen) => {
		await alterUser({ username: 'bob', password: chosen });

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual({ username: 'bob', password: chosen });
	});

	it('holds a credential stored without its URL to the one it was changed at', async () => {
		authStore.flagForBasicAuth(CLUSTER_ID, FIRST);

		await alterUser({ username: 'bob', password: 'second' });

		expect(authStore.basicAuthFor(CLUSTER_ID, CLUSTER_URL, { unscoped: 'withhold' })).toEqual(SECOND);
	});

	it('stores the last of two, sending the second only once the first is stored', async () => {
		const client = getInstanceClient({ id: CLUSTER_ID });
		beforeAnswer = settled;

		await Promise.all(
			['second', 'third'].map((chosen) =>
				onAlterUser({ username: 'bob', password: chosen, entityId: CLUSTER_ID, instanceClient: client })
			),
		);

		expect(password).toBe('third');
		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual({ username: 'bob', password: 'third' });
	});

	it('is sent though the stored credential is unreadable', async () => {
		const instanceClient = getInstanceClient({ id: CLUSTER_ID });
		localStorage.setItem(`Studio:BasicAuth:${CLUSTER_ID}`, 'not base64!');

		await onAlterUser({ username: 'alice', password: 'second', entityId: CLUSTER_ID, instanceClient });

		expect(sent).toEqual(['alter_user']);
	});

	it('ends the sign-in when the change is applied but its answer is lost', async () => {
		const client = getInstanceClient({ id: CLUSTER_ID });
		beforeAnswer = async () => {
			await expect(client.post('/', { operation: 'list_users' })).rejects.toThrow();
			await settled();
			throw new AxiosError('lost', 'ERR_NETWORK');
		};

		await expect(alterUser({ username: 'bob', password: 'second' })).rejects.toThrow('lost');
		await settled();

		expect(authStore.isKnownSignedOut(CLUSTER_ID)).toBe(true);
	});

	it('ends the sign-in when the change itself is refused', async () => {
		password = 'changed elsewhere';
		await expect(alterUser({ username: 'bob', password: 'second' })).rejects.toThrow();
		await settled();

		expect(authStore.isKnownSignedOut(CLUSTER_ID)).toBe(true);
	});

	it.each([
		['the role alone', { username: 'bob', role: 'super' }],
		["another user's password", { username: 'alice', password: 'second' }],
	])('leaves the stored password when it changes %s', async (_name, change) => {
		await alterUser(change);

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(FIRST);
	});

	it.each([
		['another user', { username: 'alice', password: 'pw', url: CLUSTER_URL }],
		['the same credential for another URL', { ...FIRST, url: 'https://moved.example.com:9925/' }],
	])('leaves a sign-in made since it was sent: %s', async (_name, newer) => {
		beforeAnswer = () => authStore.flagForBasicAuth(CLUSTER_ID, newer);

		await alterUser({ username: 'bob', password: 'second' });

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual({ username: newer.username, password: newer.password });
	});

	it('still succeeds when storage refuses the new one', async () => {
		beforeAnswer = () => {
			vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
				throw new DOMException('full', 'QuotaExceededError');
			});
		};

		await expect(alterUser({ username: 'bob', password: 'second' })).resolves.toBeTruthy();
	});
});
