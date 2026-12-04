import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';

/**
 * Why an admin read failed. Only a 403 is about permissions: every staff role holds the reads these pages
 * need, so blaming one for a timeout or a 500 sent staff looking for a role problem they didn't have.
 */
export function adminLoadFailure(error: unknown, permissions: string[]): string {
	return errorStatus(error) === 403
		? `This needs ${permissions.join(' and ')}.`
		: describeError(error).message;
}

export function AdminLoadError({ what, error, permissions }: { what: string; error: unknown; permissions: string[] }) {
	return <p className="text-sm text-destructive">Couldn't load {what}. {adminLoadFailure(error, permissions)}</p>;
}
