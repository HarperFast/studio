import { isCancelledError, QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	scheduledScalingEnabled: true,
}));

import { scheduleRead } from '@/integrations/api/cluster/scaleScheduleTestHelpers';
import { readScheduleNow, scaleScheduleQueryKey, scaleScheduleQueryOptions } from './queries';

afterEach(() => vi.resetAllMocks());

describe('readScheduleNow', () => {
	it('reads past a poll already in flight, and the page then shows that read', async () => {
		const queryClient = new QueryClient();
		const fresh = scheduleRead({ revision: 9 });
		get.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ data: fresh });
		const poll = queryClient.fetchQuery(scaleScheduleQueryOptions('clu-1')).catch((error: unknown) => error);
		expect(await readScheduleNow(queryClient, 'clu-1')).toEqual(fresh);
		expect(get).toHaveBeenCalledTimes(2);
		expect(queryClient.getQueryData(scaleScheduleQueryKey('clu-1'))).toEqual(fresh);
		expect(isCancelledError(await poll)).toBe(true);
	});

	it('never rolls back a read the page received after this one was sent', async () => {
		const queryClient = new QueryClient();
		let answer!: (value: unknown) => void;
		get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const now = readScheduleNow(queryClient, 'clu-1');
		await new Promise((resolve) => setTimeout(resolve, 5));
		queryClient.setQueryData(scaleScheduleQueryKey('clu-1'), scheduleRead({ revision: 9 }));
		answer({ data: scheduleRead({ revision: 8 }) });
		expect((await now).schedule?.revision).toBe(8);
		expect(
			queryClient.getQueryData<{ schedule: { revision: number } }>(scaleScheduleQueryKey('clu-1'))?.schedule.revision,
		)
			.toBe(9);
	});
});
