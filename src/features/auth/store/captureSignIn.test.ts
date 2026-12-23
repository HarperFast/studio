// @vitest-environment jsdom
import { authStore, EntityIds, OverallAppSignIn } from '@/features/auth/store/authStore';
import type { LocalUser } from '@/integrations/api/api.patch';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	createInstanceAuthenticationTokens: vi.fn(),
	getInstanceUserInfo: vi.fn(),
}));
vi.mock('@/integrations/api/instance/auth/createInstanceAuthenticationTokens', () => mocks);
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => mocks);

const ID = 'ins-capture' as EntityIds;
const URL = 'https://ins-capture.example.com:9925/';
const user = (username: string) => ({ username }) as LocalUser;

function signIn(username: string) {
	authStore.flagForBasicAuth(ID, { username, password: 'pw', url: URL });
	authStore.setUserForIdAndKey(ID, URL, user(username));
}

afterEach(() => {
	authStore.signOutAllLocally();
	localStorage.clear();
});

describe('captureSignIn', () => {
	it('still answers when storage refuses to be read', () => {
		const refused = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new DOMException('Access is denied', 'SecurityError');
		});

		expect(authStore.captureSignIn(ID)()).toBe(true);
		refused.mockRestore();
	});

	it('holds while nothing about the sign-in changes', () => {
		signIn('ana');
		const isCurrent = authStore.captureSignIn(ID);
		authStore.flagForBasicAuth('ins-other' as EntityIds, { username: 'bo', password: 'pw' });
		expect(isCurrent()).toBe(true);
	});

	it.each([
		['is signed out', () => authStore.signOutLocally(ID)],
		['is signed out and in again as the same user', () => {
			authStore.signOutLocally(ID);
			signIn('ana');
		}],
		['is signed in as someone else without a sign-out', () => authStore.setUserForIdAndKey(ID, URL, user('bo'))],
		['loses its session', () => authStore.setUserForIdAndKey(ID, URL, null)],
	])('ends when the entity %s', (_change, change) => {
		signIn('ana');
		const isCurrent = authStore.captureSignIn(ID);
		change();
		expect(isCurrent()).toBe(false);
	});

	it('ends when the app is signed out', () => {
		authStore.setUserForEntity(OverallAppSignIn, user('ana'));
		const isCurrent = authStore.captureSignIn(ID);
		authStore.signOutAllLocally();
		expect(isCurrent()).toBe(false);
	});

	it('ends when another tab signs out of a cookie sign-in, which stores no credential', () => {
		authStore.setUserForIdAndKey(ID, URL, user('ana'));
		const isCurrent = authStore.captureSignIn(ID);
		const generations = JSON.parse(localStorage.getItem('Studio:ExplorerAuthEpoch') ?? '{}') as Record<string, number>;
		localStorage.setItem(
			'Studio:ExplorerAuthEpoch',
			JSON.stringify({ ...generations, [ID]: (generations[ID] ?? 0) + 1 }),
		);
		expect(isCurrent()).toBe(false);
	});

	it.each([
		['a cookie', false],
		['Fabric Connect, which each tab does by itself', true],
	])('sees a sign-in another tab makes without a sign-out, with %s', async (_with, throughFabric) => {
		if (throughFabric) { authStore.flagForFabricConnect(ID, true); }
		authStore.setUserForIdAndKey(ID, URL, user('ana'));
		const isCurrent = authStore.captureSignIn(ID);

		vi.resetModules();
		const { authStore: otherTab } = await import('@/features/auth/store/authStore');
		expect(otherTab).not.toBe(authStore);
		otherTab.setUserForIdAndKey(ID, URL, user('bo'));

		expect(isCurrent()).toBe(throughFabric);
	});

	it.each([
		['ends for Fabric Connect, which goes through the app', true],
		['holds for a sign-in of its own', false],
	])('%s when another tab signs in to the app without a sign-out', async (_what, throughFabric) => {
		if (throughFabric) { authStore.flagForFabricConnect(ID, true); }
		authStore.setUserForEntity(OverallAppSignIn, user('ana'));
		authStore.setUserForIdAndKey(ID, URL, user('ana'));
		const isCurrent = authStore.captureSignIn(ID);

		vi.resetModules();
		const { authStore: otherTab } = await import('@/features/auth/store/authStore');
		otherTab.setUserForEntity(OverallAppSignIn, user('bo'));

		expect(isCurrent()).toBe(!throughFabric);
	});

	it('ends for a Fabric Connect connection this tab still holds, though another tab removed its flag', async () => {
		mocks.createInstanceAuthenticationTokens.mockResolvedValue({ operationToken: 'jwt', refreshToken: 'refresh' });
		mocks.getInstanceUserInfo.mockResolvedValue(user('ana'));
		await authStore.establishFabricConnectAuth({ id: ID, operationsUrl: URL });
		localStorage.removeItem(`Studio:FabricConnect:${ID}`);
		const isCurrent = authStore.captureSignIn(ID);

		vi.resetModules();
		const { authStore: otherTab } = await import('@/features/auth/store/authStore');
		otherTab.setUserForEntity(OverallAppSignIn, user('bo'));

		expect(isCurrent()).toBe(false);
	});

	it.each([
		['ends', true],
		['holds', false],
	])('%s when the app account changes under a proxied client: %s', async (_what, proxied) => {
		authStore.setUserForIdAndKey(ID, URL, user('ana'));
		const isCurrent = authStore.captureSignIn(ID, { proxied });

		vi.resetModules();
		const { authStore: otherTab } = await import('@/features/auth/store/authStore');
		otherTab.setUserForEntity(OverallAppSignIn, user('bo'));

		expect(isCurrent()).toBe(!proxied);
	});

	it('ends when another tab signs in with storage too full to say so', async () => {
		authStore.setUserForIdAndKey(ID, URL, user('ana'));
		const isCurrent = authStore.captureSignIn(ID);
		const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('Full', 'QuotaExceededError');
		});

		vi.resetModules();
		const { authStore: otherTab } = await import('@/features/auth/store/authStore');
		otherTab.stampSignIn(ID);
		full.mockRestore();

		expect(isCurrent()).toBe(false);
	});

	it('ends when another tab signs out, even if a write to the shared epoch at the same moment undoes its bump', async () => {
		authStore.setUserForIdAndKey(ID, URL, user('ana'));
		const isCurrent = authStore.captureSignIn(ID);
		const epoch = localStorage.getItem('Studio:ExplorerAuthEpoch');

		vi.resetModules();
		const { authStore: otherTab } = await import('@/features/auth/store/authStore');
		otherTab.signOutLocally(ID);
		if (epoch === null) { localStorage.removeItem('Studio:ExplorerAuthEpoch'); }
		else { localStorage.setItem('Studio:ExplorerAuthEpoch', epoch); }

		expect(isCurrent()).toBe(false);
	});

	it('ends when another tab replaces the stored credential', () => {
		signIn('ana');
		const isCurrent = authStore.captureSignIn(ID);
		const key = Object.keys(localStorage).find((name) =>
			name.endsWith(ID) && localStorage.getItem(name)?.startsWith('ey')
		);
		localStorage.setItem(key!, btoa(JSON.stringify({ username: 'bo', password: 'pw', url: URL })));
		expect(isCurrent()).toBe(false);
	});
});
