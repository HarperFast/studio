import { QueryClient } from '@tanstack/react-query';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));

import {
	currentUtcMonth,
	upgradePlanQueryOptions,
	upgradeSettingsQueryOptions,
	upgradeStatusQueryOptions,
} from './upgradesAdminApi';

function httpError(status: number) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { error: 'Not found' },
	});
}

const fetchWith = <T>(options: { queryFn?: unknown; queryKey: readonly unknown[] }) =>
	new QueryClient().fetchQuery(options as Parameters<QueryClient['fetchQuery']>[0]) as Promise<T>;

const SETTINGS = {
	mode: 'dry-run',
	modeSetBy: null,
	modeSetAt: null,
	refusedMode: null,
	settings: { windowStartHourUtc: 15, upgradeChecks: 'automatic' },
	invalidSettings: null,
};

beforeEach(() => {
	get.mockReset();
});

describe('upgradeSettingsQueryOptions', () => {
	it('reads the mode and settings', async () => {
		get.mockResolvedValue({ data: SETTINGS });
		await expect(fetchWith(upgradeSettingsQueryOptions())).resolves.toEqual(SETTINGS);
		expect(get).toHaveBeenCalledWith('/Admin/UpgradeSettings/', expect.anything());
	});

	it('answers null where central manager does not serve the route', async () => {
		get.mockRejectedValue(httpError(404));
		await expect(fetchWith(upgradeSettingsQueryOptions())).resolves.toBeNull();
	});

	it('answers null for a 200 that is not the settings, as a proxy page', async () => {
		get.mockResolvedValue({ data: '<!doctype html><title>Not here</title>' });
		await expect(fetchWith(upgradeSettingsQueryOptions())).resolves.toBeNull();
		get.mockResolvedValue({ data: { mode: 'off' } });
		await expect(fetchWith(upgradeSettingsQueryOptions())).resolves.toBeNull();
	});

	it('fails on any other refusal, without retrying', async () => {
		get.mockRejectedValue(httpError(403));
		await expect(fetchWith(upgradeSettingsQueryOptions())).rejects.toThrow('403');
		expect(get).toHaveBeenCalledTimes(1);
	});
});

describe('upgradeStatusQueryOptions', () => {
	it('answers null for the 404 a central manager without the report sends', async () => {
		get.mockRejectedValue(httpError(404));
		await expect(fetchWith(upgradeStatusQueryOptions())).resolves.toBeNull();
	});

	it('fills a missing list with an empty one', async () => {
		get.mockResolvedValue({ data: { mode: 'off', months: ['2026-12', '2026-11'], behind: [{ clusterId: 'c' }] } });
		const status = await fetchWith<{ behind: unknown[]; failed: unknown[]; autoPausedLines: object }>(
			upgradeStatusQueryOptions(),
		);
		expect(status.behind).toHaveLength(1);
		expect(status.failed).toEqual([]);
		expect(status.autoPausedLines).toEqual({});
	});
});

describe('upgradePlanQueryOptions', () => {
	it('asks for the month and gives every cycle a list of upgrades', async () => {
		get.mockResolvedValue({
			data: { mode: 'dry-run', month: '2026-12', cycles: [{ id: 'org-1:2026-12', status: 'planned' }], builds: null },
		});
		const plan = await fetchWith<{ cycles: Array<{ upgrades: unknown[] }>; builds: object; skipped: unknown[] }>(
			upgradePlanQueryOptions('2026-12'),
		);
		expect(get).toHaveBeenCalledWith('/Admin/Upgrade/plan?month=2026-12', expect.anything());
		expect(plan.cycles[0].upgrades).toEqual([]);
		expect(plan.builds).toEqual({});
		expect(plan.skipped).toEqual([]);
	});

	it('refuses a body that is not a plan', async () => {
		get.mockResolvedValue({ data: 'oops' });
		await expect(fetchWith(upgradePlanQueryOptions('2026-12'))).rejects.toThrow('not a plan');
	});
});

it('names the current month in UTC, as central manager does', () => {
	expect(currentUtcMonth(new Date('2026-12-31T23:30:00-05:00'))).toBe('2027-01');
});
