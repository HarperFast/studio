import type { HarperJob } from '@/integrations/api/instance/database/getJob';
import type { ImportDataResult, ImportProgressListener } from '@/integrations/api/instance/database/importData';
import { currentPage, startActivity } from '@/lib/activity/activityStore';
import { settleWithError } from '@/lib/activity/settleWithError';
import { formatDuration } from '@/lib/formatDuration';

/**
 * The progress line for a polled load job. Harper writes nothing to a job between starting and
 * finishing it, so its state and the time since submission are all there is to report.
 */
export function describeImportJob(job: HarperJob, elapsedMs: number): string {
	const state = job.status?.toUpperCase() === 'CREATED' ? 'Queued' : 'Running';
	return `${state} · ${formatDuration(elapsedMs)} · job ${job.id}`;
}

/** Lists an import as an activity from the moment it is submitted, and returns what follows it. */
export function startImportActivity(
	{ database, table }: { database: string; table: string },
	now: () => number = Date.now,
): ImportProgressListener {
	const submittedAt = now();
	const activity = startActivity({ title: `Importing into ${database}.${table}` });
	return {
		onJobUpdate(job: HarperJob) {
			// The elapsed time moves on every poll, and a job id is no use read aloud.
			activity.update({ detail: describeImportJob(job, now() - submittedAt), quiet: true });
		},
		onSuccess({ message }: ImportDataResult) {
			// The dialog goes on to the table, so that is where its result belongs.
			const [instancePage] = currentPage().split('/databases');
			const page = [instancePage, 'databases', encodeURIComponent(database), encodeURIComponent(table)].join('/');
			activity.succeed({ serverMessage: message, page });
		},
		onError(error: Error) {
			settleWithError(activity, error);
		},
	};
}
