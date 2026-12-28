import { Button } from '@/components/ui/button';
import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';
import { isAxiosError } from 'axios';
import { CircleAlertIcon, RefreshCwIcon } from 'lucide-react';

/** In place of what a read would have drawn, so a failed read never looks like an empty table or record. */
export function ReadError({ error, subject, retrying, onRetry }: {
	error: unknown;
	/** What Studio couldn't load: `database.table`, or an operation's answer. */
	subject: string;
	retrying: boolean;
	onRetry: () => void;
}) {
	return (
		<div
			role="alert"
			className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3"
		>
			<div className="flex items-start gap-2 min-w-0">
				<CircleAlertIcon className="size-4 shrink-0 mt-0.5 text-destructive" aria-hidden />
				<div className="grid gap-0.5 min-w-0">
					<p className="text-sm font-medium text-destructive">Studio couldn't load {subject}</p>
					<p className="text-xs text-muted-foreground break-words">{describeReadError(error)}</p>
				</div>
			</div>
			<Button variant="defaultOutline" size="sm" onClick={onRetry} disabled={retrying}>
				<RefreshCwIcon />
				Retry
			</Button>
		</div>
	);
}

/**
 * Why a read failed. Harper refuses a role with one sentence for every cause, and lists what it refused
 * beside it (harper v5.4.6 security/data_objects/PermissionResponseObject.ts), so both are said here.
 */
export function describeReadError(error: unknown): string {
	const { message } = describeError(error);
	const answer = isAxiosError(error) ? error.response?.data : undefined;
	if (errorStatus(error) !== 403 || typeof answer !== 'object' || answer === null) {
		return message;
	}
	const { unauthorized_access, invalid_schema_items } = answer;
	if (!Array.isArray(unauthorized_access) && !Array.isArray(invalid_schema_items)) {
		return message;
	}
	const refused = [unauthorized_access, invalid_schema_items].flat().filter((item) => typeof item === 'string');
	return `Your role isn't allowed to read this${
		invalid_schema_items?.length ? ', or it no longer exists' : ''
	}. An administrator can change what your role may read. Harper's answer: ${refused.join('; ') || message}.`;
}
