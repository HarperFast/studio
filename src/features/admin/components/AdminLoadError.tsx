import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';

/** Why an admin read failed: only a 403 is about permissions. */
export function adminLoadFailure(error: unknown, permissions: string[]): string {
	return errorStatus(error) === 403
		? `This needs ${permissions.join(' and ')}.`
		: describeError(error).message;
}

export function AdminLoadError({ what, error, permissions }: { what: string; error: unknown; permissions: string[] }) {
	return <p className="text-sm text-destructive">Couldn't load {what}. {adminLoadFailure(error, permissions)}</p>;
}
