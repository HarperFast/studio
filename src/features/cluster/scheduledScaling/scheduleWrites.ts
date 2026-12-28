import {
	readScaleScheduleRefusal,
	ScaleSchedule,
	ScaleScheduleRead,
	ScaleScheduleRefusal,
} from '@/integrations/api/cluster/scaleSchedule';
import { isUnknownWriteOutcome } from '@/integrations/api/unansweredWrite';
import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';
import { stillAt } from './scheduleDraft';

export type WriteOutcome =
	| { kind: 'saved'; read: ScaleScheduleRead | null }
	| { kind: 'refused'; refusal: ScaleScheduleRefusal }
	/** The schedule moved on from the one the write was made against; `unanswered` when the write's own fate is unknown. */
	| { kind: 'stale'; read: ScaleScheduleRead; unanswered: boolean }
	/** The write went unanswered and the schedule is still as it was: a retry is refused rather than applied twice. */
	| { kind: 'unconfirmed'; read: ScaleScheduleRead }
	/** The write went unanswered and the schedule couldn't be read to check. */
	| { kind: 'unknown'; message: string }
	| { kind: 'failed'; message: string };

/**
 * Sends one schedule write and settles what happened to it. A write that went unanswered is confirmed only when a
 * fresh read holds exactly what it sent (`landed`): a moved revision may be someone else's save. Every write is
 * conditional — on the revision read, or on there being no schedule yet — so a retry racing a late first attempt is
 * refused, never applied twice.
 */
export async function settleScheduleWrite(
	send: () => Promise<ScaleScheduleRead | null>,
	{ reload, base, landed }: {
		reload: () => Promise<ScaleScheduleRead>;
		/** The schedule the write was made against; `null` for a create. */
		base: ScaleSchedule | null;
		landed: (read: ScaleScheduleRead) => boolean;
	},
): Promise<WriteOutcome> {
	try {
		return { kind: 'saved', read: await send() };
	} catch (error) {
		const refusal = readScaleScheduleRefusal(error);
		if (refusal?.code === 'stale-revision') {
			try {
				return { kind: 'stale', read: await reload(), unanswered: false };
			} catch (reloadError) {
				return { kind: 'failed', message: describeError(reloadError).message };
			}
		}
		if (refusal) {
			return { kind: 'refused', refusal };
		}
		// A server failure may come after the write committed (the answer is built after it), so it is checked too.
		const status = errorStatus(error);
		if (!isUnknownWriteOutcome(error) && !(status !== undefined && status >= 500)) {
			return { kind: 'failed', message: describeError(error).message };
		}
		let read: ScaleScheduleRead;
		try {
			read = await reload();
		} catch (reloadError) {
			return { kind: 'unknown', message: describeError(reloadError).message };
		}
		if (landed(read)) {
			return { kind: 'saved', read };
		}
		return stillAt(read, base) ? { kind: 'unconfirmed', read } : { kind: 'stale', read, unanswered: true };
	}
}
