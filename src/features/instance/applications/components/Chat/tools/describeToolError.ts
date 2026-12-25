import { OfflineError } from '@/integrations/api/offlineError';
import { ReplicationFailedError } from '@/integrations/api/replication';
import { isUnansweredWrite, UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { describeError } from '@/react-query/queryClient';
import { toast } from 'sonner';

// After the peers' own reasons, which are server text, so the advice is what the model reads last.
export const REPLICATION_FAILED_ADVICE = "The node Studio sent this to accepted it, but the peers above didn't confirm "
	+ 'it, so it may have taken effect on some nodes and not others. Check the current state before you try again, or '
	+ 'it may happen twice.';

export function describeToolError(err: unknown): string {
	if (isUnansweredWrite(err)) {
		return UNANSWERED_WRITE_MESSAGE;
	}
	if (err instanceof ReplicationFailedError) {
		return `${err.message}\n${REPLICATION_FAILED_ADVICE}`;
	}
	return err instanceof OfflineError ? err.message : String(err);
}

/** A loading toast never dismisses itself, so a failed tool must replace its progress toast. */
export function toastToolFailure(toastId: string | number, err: unknown) {
	const { title, description } = describeError(err);
	toast.error(title, { id: toastId, description, duration: 10_000 });
}
