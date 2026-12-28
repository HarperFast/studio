import { Button } from '@/components/ui/button';
import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';

export function adminLoadFailure(error: unknown, permissions: string[]): string {
	return errorStatus(error) === 403
		? `This needs ${permissions.join(' and ')}.`
		: describeError(error).message;
}

/** `query`, when given, offers to try again, except after a refusal, which trying again does not change. */
export function AdminLoadError({ what, error, permissions, query }: {
	what: string;
	error: unknown;
	permissions: string[];
	query?: { refetch: () => unknown; isFetching: boolean };
}) {
	const message = <>Couldn't load {what}. {adminLoadFailure(error, permissions)}</>;
	if (!query || errorStatus(error) === 403) { return <p className="text-sm text-destructive">{message}</p>; }
	return (
		<div className="flex flex-wrap items-center gap-2">
			<p className="text-sm text-destructive">{message}</p>
			<Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
				{query.isFetching ? 'Retrying…' : 'Retry'}
			</Button>
		</div>
	);
}
