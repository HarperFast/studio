import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/apiClient', () => ({
	apiClient: { defaults: { baseURL: 'https://cm.example.com' } },
}));

vi.mock('@/features/auth/store/authStore', () => ({
	OverallAppSignIn: 'OverallAppSignIn',
	authStore: {
		getOperationsUrl: vi.fn(),
		checkForFabricConnect: vi.fn(),
		checkForBasicAuth: vi.fn(),
		basicAuthFor: vi.fn(),
		getOperationToken: vi.fn(),
	},
}));

import { authStore } from '@/features/auth/store/authStore';
import { resolveInstanceConnection } from './resolveInstanceConnection';

const mockAuthStore = vi.mocked(authStore);

beforeEach(() => {
	vi.resetAllMocks();
	mockAuthStore.checkForFabricConnect.mockReturnValue(false);
	mockAuthStore.checkForBasicAuth.mockReturnValue(undefined);
	mockAuthStore.basicAuthFor.mockReturnValue(undefined);
	mockAuthStore.getOperationToken.mockReturnValue(undefined);
});

/** A credential stored for the entity, which `basicAuthFor` hands over only for `enteredFor`. */
function storeBasicAuth(enteredFor: string) {
	const credential = { username: 'admin', password: 'pw' };
	mockAuthStore.checkForBasicAuth.mockReturnValue(credential);
	mockAuthStore.basicAuthFor.mockImplementation((_id, url) => url === enteredFor ? credential : undefined);
}

describe('resolveInstanceConnection', () => {
	it('uses basic auth for a direct connection', () => {
		mockAuthStore.getOperationsUrl.mockReturnValue('https://host:9925');
		storeBasicAuth('https://host:9925');

		const { url, headers, credentials, mode } = resolveInstanceConnection({ id: 'ins-1' });

		expect(url).toBe('https://host:9925/');
		expect(headers.Authorization).toBe(`Basic ${btoa('admin:pw')}`);
		expect(headers.Accept).toBe('text/event-stream');
		expect(headers['Content-Type']).toBe('application/json');
		// Direct + basic auth → no cookies needed.
		expect(credentials).toBe('same-origin');
		expect(mode).toBe('direct');
		// The rule live clients use, which still sends a credential stored before its URL was recorded.
		expect(mockAuthStore.basicAuthFor).toHaveBeenCalledWith('ins-1', 'https://host:9925', { unscoped: 'send' });
	});

	it("leaves basic auth off a URL it was not entered for, and sends that host's cookies", () => {
		mockAuthStore.getOperationsUrl.mockReturnValue('https://host:9925/');
		storeBasicAuth('https://old-host:9925/');

		const { headers, credentials, mode } = resolveInstanceConnection({ id: 'ins-1' });

		expect(headers.Authorization).toBeUndefined();
		expect(credentials).toBe('include');
		expect(mode).toBe('direct');
	});

	it('checks the URL a port override makes, not the one it overrode', () => {
		storeBasicAuth('https://host:9925');

		const { headers } = resolveInstanceConnection({ id: 'ins-1', operationsUrl: 'https://host:9925', port: 9926 });

		expect(headers.Authorization).toBeUndefined();
		expect(mockAuthStore.basicAuthFor).toHaveBeenCalledWith('ins-1', 'https://host:9926/', { unscoped: 'send' });
	});

	it('uses a direct Bearer token when Fabric Connect resolved to direct', () => {
		mockAuthStore.getOperationsUrl.mockReturnValue('https://host:9925');
		mockAuthStore.checkForFabricConnect.mockReturnValue(true);
		mockAuthStore.getOperationToken.mockReturnValue('jwt-123');

		const { url, headers, credentials, mode } = resolveInstanceConnection({ id: 'clu-abc' });

		// Direct instance URL (NOT the proxy) + Bearer → SSE streams.
		expect(url).toBe('https://host:9925/');
		expect(headers.Authorization).toBe('Bearer jwt-123');
		expect(credentials).toBe('same-origin');
		expect(mode).toBe('direct');
	});

	it('uses cookie credentials for a direct connection without basic auth', () => {
		mockAuthStore.getOperationsUrl.mockReturnValue('https://host:9925/');

		const { url, headers, credentials } = resolveInstanceConnection({ id: 'ins-1' });

		expect(url).toBe('https://host:9925/');
		expect(headers.Authorization).toBeUndefined();
		expect(credentials).toBe('include');
	});

	it('routes a cluster through the fabric-connect proxy', () => {
		mockAuthStore.checkForFabricConnect.mockReturnValue(true);
		// Basic auth must be ignored on the proxy path (cookies are used instead).
		mockAuthStore.getOperationsUrl.mockReturnValue('https://host:9925/');
		storeBasicAuth('https://host:9925/');

		const { url, headers, credentials, mode } = resolveInstanceConnection({ id: 'clu-abc' });

		expect(url).toBe('https://cm.example.com/Cluster/clu-abc/operation/');
		expect(headers.Authorization).toBeUndefined();
		expect(credentials).toBe('include');
		expect(mode).toBe('proxy');
	});

	it('routes an instance through the fabric-connect proxy', () => {
		mockAuthStore.checkForFabricConnect.mockReturnValue(true);

		const { url } = resolveInstanceConnection({ id: 'ins-xyz' });

		expect(url).toBe('https://cm.example.com/HDBInstance/ins-xyz/operation/');
	});

	it('honors an explicit operationsUrl with port/secure overrides', () => {
		const { url } = resolveInstanceConnection({
			id: 'ins-1',
			operationsUrl: 'https://host:9925',
			port: 9999,
			secure: false,
		});

		expect(url).toBe('http://host:9999/');
	});

	it('throws when no operations URL can be resolved', () => {
		mockAuthStore.getOperationsUrl.mockReturnValue(undefined);
		expect(() => resolveInstanceConnection({ id: 'ins-1' })).toThrow(/No operations URL/);
	});
});
