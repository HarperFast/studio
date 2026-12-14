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
});
