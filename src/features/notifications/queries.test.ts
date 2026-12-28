import { fetchSystemStatus } from '@/features/notifications/queries';
import { centralManager } from '@/test/fakeCentralManager';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);

beforeEach(() => centralManager.reset());

describe('fetchSystemStatus', () => {
	it('keeps the notices Studio can render and skips the rest', async () => {
		centralManager.on('get', '/SystemStatus/', () => [
			{ id: 'sta-1', type: 'info', message: 'Shipped', url: null, startAt: null, endAt: '2026-12-20T00:00:00Z' },
			{ id: 'sta-2', type: 42, message: 'A type that is not text' },
			{ id: 'sta-3', type: 'info', message: 'A link that is not text', url: { href: 'x' } },
			null,
		]);

		expect((await fetchSystemStatus()).map(({ id }) => id)).toEqual(['sta-1']);
	});

	it('fails on an answer that is not a list, or whose every notice is unreadable', async () => {
		centralManager.on('get', '/SystemStatus/', () => '<!doctype html><title>Proxy</title>');
		await expect(fetchSystemStatus()).rejects.toThrow("The notifications answer wasn't a list.");

		centralManager.on('get', '/SystemStatus/', () => [{ id: 1 }]);
		await expect(fetchSystemStatus()).rejects.toThrow('None of the notifications could be read.');
	});

	it('reads an empty list as no notices', async () => {
		centralManager.on('get', '/SystemStatus/', () => []);
		await expect(fetchSystemStatus()).resolves.toEqual([]);
	});
});
