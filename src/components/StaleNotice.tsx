import { Button } from '@/components/ui/button';
import { formatUtc } from '@/lib/utcTime';
import { RefreshCwIcon } from 'lucide-react';

/**
 * Says that what is on screen is the last successful read, not the current state: a refresh failed after it. The
 * reader keeps the data and can try again.
 */
export function StaleNotice(
	{ what, readAt, onRetry, retrying }: { what: string; readAt: number; onRetry: () => void; retrying: boolean },
) {
	return (
		<div
			role="status"
			className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-yellow/40 bg-yellow/10 px-3 py-2 text-sm"
		>
			<span>
				Couldn't refresh {what}. Showing what was last read{readAt ? `, ${formatUtc(readAt)}` : ''}.
			</span>
			<Button type="button" size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
				<RefreshCwIcon className={retrying ? 'animate-spin' : undefined} />
				{retrying ? 'Retrying…' : 'Retry'}
			</Button>
		</div>
	);
}

/** A read that answered before and failed on its latest refresh: its data is still the last answer, not the current. */
export function isStale(query: { isError: boolean; data: unknown }): boolean {
	return query.isError && query.data !== undefined;
}
