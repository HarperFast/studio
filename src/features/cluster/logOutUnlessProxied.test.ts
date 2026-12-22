/** @vitest-environment jsdom */
import type { AxiosInstance } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { onInstanceLogoutSubmit } = vi.hoisted(() => ({ onInstanceLogoutSubmit: vi.fn() }));
vi.mock('@/integrations/api/instance/auth/onInstanceLogoutSubmit', () => ({ onInstanceLogoutSubmit }));

// Imported after jsdom localStorage exists — the store snapshots it in its constructor.
const { authStore } = await import('@/features/auth/store/authStore');
const { logOutUnlessProxied } = await import('./logOutUnlessProxied');

const NODE_URL = 'https://node-1.example.com:9925/';

function sent() {
	return onInstanceLogoutSubmit.mock.calls.map(([{ entityId, instanceClient }]) => ({
		entityId,
		baseURL: (instanceClient as AxiosInstance).defaults.baseURL,
		withCredentials: (instanceClient as AxiosInstance).defaults.withCredentials,
	}));
}

beforeEach(() => {
	onInstanceLogoutSubmit.mockResolvedValue({ message: 'Logout successful' });
});

afterEach(() => {
	vi.resetAllMocks();
	vi.restoreAllMocks();
	authStore.signOutLocally('ins-1');
	localStorage.clear();
});

describe(logOutUnlessProxied, () => {
	it("posts the logout over the entity's own connection, with its cookies", async () => {
		await logOutUnlessProxied('ins-1', NODE_URL);

		expect(sent()).toEqual([{ entityId: 'ins-1', baseURL: NODE_URL, withCredentials: true }]);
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

		expect(sent()).toEqual([{ entityId: 'ins-1', baseURL: NODE_URL, withCredentials: false }]);
	});

	it('resolves when the logout fails', async () => {
		onInstanceLogoutSubmit.mockRejectedValue(new Error('Request failed with status code 500'));

		await expect(logOutUnlessProxied('ins-1', NODE_URL)).resolves.toBeUndefined();
		expect(onInstanceLogoutSubmit).toHaveBeenCalledTimes(1);
	});
});
