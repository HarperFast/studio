import { upgradeScheduleQueryOptions, upgradesOnAt } from '@/features/upgrades/queries';
import type { UpgradeSchedule } from '@/features/upgrades/types';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);

const schedule = { organizationId: 'org-a', track: 'standard', hold: null, slot: null, nextCycle: null, upcoming: [] };
const fetchSchedule = (organizationId: string) =>
	new QueryClient().fetchQuery({ ...upgradeScheduleQueryOptions(organizationId), retry: false });

beforeEach(() => centralManager.reset());

describe('upgradeScheduleQueryOptions, the gate for every automatic-upgrade screen', () => {
	it("answers the organization's schedule when central manager does", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => schedule);

		await expect(fetchSchedule('org-a')).resolves.toEqual({ ...schedule, blackouts: [] });
		expect(centralManager.requests[0].params).toEqual({ organizationId: 'org-a' });
	});

	it.each([404, 403])('reads a %i as off, without failing', async (status) => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(status));
		await expect(fetchSchedule('org-a')).resolves.toBeNull();
	});

	it('reads a central manager without the route as off', async () => {
		await expect(fetchSchedule('org-a')).resolves.toBeNull();
	});

	it("fails on an answer that is not this organization's schedule: neither yes nor no", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => ({ ...schedule, organizationId: 'org-b' }));
		await expect(fetchSchedule('org-a')).rejects.toThrow("wasn't in a form Studio recognizes");

		centralManager.on('get', '/UpgradeSchedule/', () => '<!doctype html><title>Studio</title>');
		await expect(fetchSchedule('org-a')).rejects.toThrow("wasn't in a form Studio recognizes");
	});

	it('fails on a server error, keeping what the cache already holds', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(503));
		await expect(fetchSchedule('org-a')).rejects.toThrow();
	});
});

describe('upgradesOnAt', () => {
	const answer = { ...schedule, blackouts: [] } as unknown as UpgradeSchedule;

	it('counts a yes until three refetches have failed in a row, and never a no', () => {
		expect(upgradesOnAt(answer, 0, 14 * 60_000)).toBe(true);
		expect(upgradesOnAt(answer, 0, 15 * 60_000)).toBe(false);
		expect(upgradesOnAt(null, Date.now(), Date.now())).toBe(false);
		expect(upgradesOnAt(undefined, 0, 0)).toBe(false);
	});
});
