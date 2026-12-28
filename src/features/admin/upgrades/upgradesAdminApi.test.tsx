/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get, patch, session } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), session: { generation: 0 } }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, patch } }));
vi.mock('@/features/auth/store/authStore', () => ({
	OverallAppSignIn: 'OverallAppSignIn',
	authStore: { getSignOutGeneration: () => session.generation, getSignInRevision: () => 0 },
}));

import { withSession } from './staffWrite';
import {
	currentUtcMonth,
	upgradePlanQueryOptions,
	upgradeSettingsQueryOptions,
	upgradeStatusQueryOptions,
	useChangeUpgradeSettingsMutation,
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

const fetchWith = <T,>(options: { queryFn?: unknown; queryKey: readonly unknown[] }) =>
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
	patch.mockReset();
	session.generation = 0;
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

describe('useChangeUpgradeSettingsMutation', () => {
	function change() {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const queryClient = new QueryClient();
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);
		return renderHook(() => useChangeUpgradeSettingsMutation(), { wrapper }).result;
	}

	it('sends nothing once the session that asked for the change has ended', async () => {
		get.mockImplementation(async () => {
			session.generation++;
			return { data: SETTINGS };
		});
		const mutation = change();
		const asked = withSession({ settings: { windowStartHourUtc: 16 }, openedWith: SETTINGS.settings });
		await act(async () => {
			await expect(mutation.current.mutateAsync(asked)).rejects.toThrow(
				'The session changed before the change was sent.',
			);
		});
		expect(patch).not.toHaveBeenCalled();
	});

	it('sends nothing when the fresh read finds no settings to check against', async () => {
		get.mockResolvedValue({ data: '<html></html>' });
		const mutation = change();
		await act(async () => {
			await expect(
				mutation.current.mutateAsync(withSession({ settings: { stuckDays: 3 }, openedWith: { stuckDays: 2 } })),
			).rejects.toThrow('did not answer with the settings');
		});
		expect(patch).not.toHaveBeenCalled();
	});
});
