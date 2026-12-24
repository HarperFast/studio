import type { ActivityHandle } from '@/lib/activity/activityStore';
import { describeError, shouldToastOwnFailure } from '@/react-query/queryClient';

/**
 * Ends an activity with the error its work threw. A write nobody answered, or a restart not seen back, may have
 * worked, so it ends unknown with the copy that says what to check; only a real failure ends as failed. Reported to
 * RUM too, as the global handler these mutations opt out of would.
 */
export function settleWithError(activity: ActivityHandle, error: unknown, detail?: string): void {
	console.error(error);
	const { title, message } = describeError(error);
	if (shouldToastOwnFailure(error)) {
		activity.fail({ detail, serverMessage: message });
	} else {
		activity.unknown({ label: title, detail: message });
	}
}
