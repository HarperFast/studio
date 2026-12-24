import { NOTICES_REFUSED, organizationNoticesQueryOptions } from '@/features/notifications/organizationNotices';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);

const fetchNotices = (organizationId = 'org-a') =>
	new QueryClient().fetchQuery({ ...organizationNoticesQueryOptions('usr-1', organizationId), retry: false });

beforeEach(() => centralManager.reset());

describe('organizationNoticesQueryOptions', () => {
	it("asks for the organization's notices and keeps only well-formed ones of that organization", async () => {
		centralManager.on('get', '/OrganizationNotification/', () => [
			{
				id: 'onot-1',
				organizationId: 'org-a',
				type: 'upgrade',
				title: 'Automatic Harper upgrade',
				message: 'Stage clusters upgrade soon.',
				timeline: [{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Scheduled' }, { key: 7 }],
			},
			{ id: 'onot-2', organizationId: 'org-b', type: 'info', title: 'Elsewhere', message: '', timeline: [] },
			'garbage',
		]);

		const notices = await fetchNotices();

		expect(centralManager.requests[0]).toMatchObject({
			path: '/OrganizationNotification/',
			params: { organizationId: 'org-a' },
		});
		expect(notices).toEqual([
			expect.objectContaining({
				id: 'onot-1',
				url: null,
				timeline: [{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Scheduled' }],
			}),
		]);
	});

	it('reads a 404 as "no notices here" rather than failing', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(404));
		await expect(fetchNotices()).resolves.toBeNull();
	});

	it('reads a 403 as refused, which is neither notices nor a failure', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(403));
		await expect(fetchNotices()).resolves.toBe(NOTICES_REFUSED);
	});

	it('fails on a server error, so the poll tries again', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(503));
		await expect(fetchNotices()).rejects.toThrow();
	});

	it('fails on an answer that is not a list, rather than reading it as no notices', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => '<!doctype html><title>Proxy</title>');
		await expect(fetchNotices()).rejects.toThrow("The organization's notices answer wasn't a list.");
	});

	it('stops polling once the route answered "no notices here", and polls every minute otherwise', () => {
		const { refetchInterval } = organizationNoticesQueryOptions('usr-1', 'org-a');
		const intervalFor = (data: unknown) =>
			(refetchInterval as (query: { state: { data: unknown } }) => number | false)({ state: { data } });
		expect(intervalFor(null)).toBe(false);
		expect(intervalFor(NOTICES_REFUSED)).toBe(false);
		expect(intervalFor([])).toBe(60_000);
		expect(intervalFor(undefined)).toBe(60_000);
	});

	it('keys the list by user and organization', () => {
		expect(organizationNoticesQueryOptions('usr-1', 'org-a').queryKey).toEqual([
			'organization-notifications',
			'usr-1',
			'org-a',
		]);
	});
});
