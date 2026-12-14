import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { settleScheduleWrite } from './scheduleWrites';
import { schedule, scheduleRead } from './testFixtures';

const config = { headers: new AxiosHeaders(), method: 'patch', url: '/ClusterScaleSchedule/clu-1' };

function answered(status: number, data: unknown = {}) {
	return new AxiosError('refused', 'ERR_BAD_REQUEST', config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data,
	});
}
const unanswered = () => new AxiosError('timeout', 'ECONNABORTED', config);

const base = schedule();
const ours = scheduleRead({ revision: 8, scaleDownAt: null });
const someoneElses = scheduleRead({ revision: 8, capacityNeededBy: '2027-02-17T14:00:00.000Z' });
const landed = (read: { schedule: unknown }) => read.schedule === ours.schedule;

describe('settleScheduleWrite', () => {
	it('is saved when the control plane answers', async () => {
		expect(await settleScheduleWrite(async () => ours, { reload: vi.fn(), base, landed })).toEqual({
			kind: 'saved',
			read: ours,
		});
	});

	it('passes a refusal on to be shown beside its control', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(answered(400, { code: 'region-shrinks' })), {
			reload: vi.fn(),
			base,
			landed,
		});
		expect(result).toMatchObject({ kind: 'refused', refusal: { code: 'region-shrinks' } });
	});

	it('reads the schedule again on a stale revision, for the draft to be reviewed against', async () => {
		const reload = vi.fn().mockResolvedValue(someoneElses);
		const result = await settleScheduleWrite(() => Promise.reject(answered(409, { code: 'stale-revision' })), {
			reload,
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'stale', read: someoneElses, unanswered: false });
	});

	it('confirms an unanswered write only when the schedule read back holds what it sent', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(unanswered()), {
			reload: vi.fn().mockResolvedValue(ours),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'saved', read: ours });
	});

	it('offers a retry when an unanswered write left the schedule as it was', async () => {
		const unchanged = scheduleRead();
		const result = await settleScheduleWrite(() => Promise.reject(unanswered()), {
			reload: vi.fn().mockResolvedValue(unchanged),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'unconfirmed', read: unchanged });
	});

	it('never takes someone else’s save for its own', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(answered(504)), {
			reload: vi.fn().mockResolvedValue(someoneElses),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'stale', read: someoneElses, unanswered: true });
	});

	it('checks a write answered with an unreadable body the same way', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(new UnconfirmedWriteError('unreadable')), {
			reload: vi.fn().mockResolvedValue(ours),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'saved', read: ours });
	});

	it('says the outcome is unknown when the schedule cannot be read to check', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(unanswered()), {
			reload: vi.fn().mockRejectedValue(new Error('offline')),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'unknown', message: 'offline' });
	});

	it('checks a server failure too, which can come after the write committed', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(answered(500, { error: 'response failed' })), {
			reload: vi.fn().mockResolvedValue(ours),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'saved', read: ours });
	});

	it('reports any other failure as it is', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(new Error('boom')), {
			reload: vi.fn(),
			base,
			landed,
		});
		expect(result).toEqual({ kind: 'failed', message: 'boom' });
	});

	it('treats a create that went unanswered with no schedule yet as not done', async () => {
		const result = await settleScheduleWrite(() => Promise.reject(unanswered()), {
			reload: vi.fn().mockResolvedValue(scheduleRead(null)),
			base: null,
			landed,
		});
		expect(result.kind).toBe('unconfirmed');
	});
});
