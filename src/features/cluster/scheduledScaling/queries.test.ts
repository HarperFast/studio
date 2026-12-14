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

	it('never rolls back a newer read the page holds, and answers with it', async () => {
		const queryClient = new QueryClient();
		let answer!: (value: unknown) => void;
		get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const now = readScheduleNow(queryClient, 'clu-1');
		await new Promise((resolve) => setTimeout(resolve, 5));
		queryClient.setQueryData(scaleScheduleQueryKey('clu-1'), scheduleRead({ revision: 9 }));
		answer({ data: scheduleRead({ revision: 8 }) });
		expect((await now).schedule?.revision).toBe(9);
		expect(
			queryClient.getQueryData<{ schedule: { revision: number } }>(scaleScheduleQueryKey('clu-1'))?.schedule.revision,
		)
			.toBe(9);
	});

	it('answers with a newer read that lands while it cancels the poll', async () => {
		const queryClient = new QueryClient();
		get.mockResolvedValueOnce({ data: scheduleRead({ revision: 8 }) });
		const cancel = queryClient.cancelQueries.bind(queryClient);
		vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (filters) => {
			queryClient.setQueryData(scaleScheduleQueryKey('clu-1'), scheduleRead({ revision: 9 }));
			return cancel(filters);
		});
		expect((await readScheduleNow(queryClient, 'clu-1')).schedule?.revision).toBe(9);
	});

	it('stands by a refusal asked for after it, but not by a poll that merely failed', async () => {
		for (const [status, refuses] of [[403, true], [429, false]] as const) {
			const queryClient = new QueryClient();
			let answer!: (value: unknown) => void;
			const error = Object.assign(new Error('failed'), { status });
			get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockRejectedValueOnce(error);
			const now = readScheduleNow(queryClient, 'clu-1').catch((thrown: unknown) => thrown);
			await queryClient.fetchQuery(scaleScheduleQueryOptions('clu-1')).catch(() => {});
			answer({ data: scheduleRead({ revision: 8 }) });
			const result = await now;
			expect(result === error).toBe(refuses);
		}
	});

	it('orders two reads that land in one millisecond by when they were asked', async () => {
		vi.useFakeTimers({ now: Date.parse('2027-02-10T12:00:00Z'), toFake: ['Date'] });
		try {
			const queryClient = new QueryClient();
			let answer!: (value: unknown) => void;
			get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
				.mockResolvedValueOnce({ data: scheduleRead({ revision: 8, scaleUpStartsAt: '2027-02-14T14:00:00.000Z' }) });
			const now = readScheduleNow(queryClient, 'clu-1');
			await queryClient.fetchQuery(scaleScheduleQueryOptions('clu-1'));
			answer({ data: scheduleRead({ revision: 8 }) });
			expect((await now).schedule?.scaleUpStartsAt).toBe('2027-02-14T14:00:00.000Z');
			expect(
				queryClient.getQueryData<{ schedule: { scaleUpStartsAt: string } }>(scaleScheduleQueryKey('clu-1'))?.schedule
					.scaleUpStartsAt,
			).toBe('2027-02-14T14:00:00.000Z');
		} finally {
			vi.useRealTimers();
		}
	});
});
