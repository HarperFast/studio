/** @vitest-environment jsdom */
import type { AxiosInstance } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { onInstanceLogoutSubmit } = vi.hoisted(() => ({ onInstanceLogoutSubmit: vi.fn() }));
vi.mock('@/integrations/api/instance/auth/onInstanceLogoutSubmit', () => ({ onInstanceLogoutSubmit }));

// Imported after jsdom localStorage exists — the store snapshots it in its constructor.
const { authStore } = await import('@/features/auth/store/authStore');
const { logOutUnlessProxied } = await import('./logOutUnlessProxied');

const NODE_URL = 'https://node-1.example.com:9925/';
const credential = { username: 'admin', password: 'pw' };

function sent() {
	return onInstanceLogoutSubmit.mock.calls.map(([{ entityId, instanceClient }]) => {
		const { baseURL, withCredentials, auth, timeout, headers } = (instanceClient as AxiosInstance).defaults;
		return { entityId, baseURL, withCredentials, auth, timeout, bearer: headers.Authorization };
	});
}

beforeEach(() => {
	onInstanceLogoutSubmit.mockResolvedValue({ message: 'Logout successful' });
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.resetAllMocks();
	vi.restoreAllMocks();
	authStore.signOutLocally('ins-1');
	localStorage.clear();
});

describe(logOutUnlessProxied, () => {
	it("posts the logout over the entity's own connection, with its cookies and a short timeout", async () => {
		await logOutUnlessProxied('ins-1', NODE_URL);

		expect(sent()).toEqual([
			{
				entityId: 'ins-1',
				baseURL: NODE_URL,
				withCredentials: true,
				auth: undefined,
				timeout: 10_000,
				bearer: undefined,
			},
		]);
	});

	it('posts nothing for a sign-in reached through the Fabric Connect proxy', async () => {
		authStore.flagForFabricConnect('ins-1', true);

		await logOutUnlessProxied('ins-1', NODE_URL);

		expect(onInstanceLogoutSubmit).not.toHaveBeenCalled();
	});

	it('still posts for a Fabric Connect sign-in that holds its direct token', async () => {
		authStore.flagForFabricConnect('ins-1', true);
		vi.spyOn(authStore, 'getOperationToken').mockReturnValue('jwt-abc');

		await logOutUnlessProxied('ins-1', NODE_URL);

		expect(sent()).toEqual([
			{
				entityId: 'ins-1',
				baseURL: NODE_URL,
				withCredentials: false,
				auth: undefined,
				timeout: 10_000,
				bearer: 'Bearer jwt-abc',
			},
		]);
	});

	it('sends a stored credential only to the URL it was entered for', async () => {
		authStore.flagForBasicAuth('ins-1', { ...credential, url: NODE_URL });

		await logOutUnlessProxied('ins-1', NODE_URL);
		await logOutUnlessProxied('ins-1', 'https://node-1.example.net:9925/');

		expect(sent().map(({ auth, withCredentials }) => ({ auth, withCredentials }))).toEqual([
			{ auth: credential, withCredentials: false },
			{ auth: undefined, withCredentials: true },
		]);
	});

	it('withholds a credential stored without its URL, which live requests still send', async () => {
		authStore.flagForBasicAuth('ins-1', credential);

		await logOutUnlessProxied('ins-1', NODE_URL);

		expect(sent().map(({ auth, withCredentials }) => ({ auth, withCredentials }))).toEqual([
			{ auth: undefined, withCredentials: true },
		]);
	});

	it('resolves without posting when the stored credential will not parse', async () => {
		localStorage.setItem('Studio:BasicAuth:ins-1', 'not a stored credential');

		await expect(logOutUnlessProxied('ins-1', NODE_URL)).resolves.toBeUndefined();
		expect(onInstanceLogoutSubmit).not.toHaveBeenCalled();
	});

	it('resolves when the logout fails', async () => {
		onInstanceLogoutSubmit.mockRejectedValue(new Error('Request failed with status code 500'));

		await expect(logOutUnlessProxied('ins-1', NODE_URL)).resolves.toBeUndefined();
		expect(onInstanceLogoutSubmit).toHaveBeenCalledTimes(1);
	});
});
