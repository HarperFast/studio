import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { isUnknownWriteOutcome, OUTCOME_UNKNOWN_TITLE } from '@/integrations/api/unansweredWrite';
import { describeError } from '@/react-query/queryClient';

/**
 * A failed request shown beside the control that sent it, in the words central manager chose for customers. A write
 * that got no verdict is never headed as failed: it may have landed. A failed read passes `onRetry`.
 */
export function ServerRefusal(
	{ title, error, onRetry, retrying = false }: {
		title: string;
		error: unknown;
		onRetry?: () => void;
		retrying?: boolean;
	},
) {
	return (
		<Alert variant="destructive">
			<AlertTitle className="line-clamp-none">
				{isUnknownWriteOutcome(error) ? OUTCOME_UNKNOWN_TITLE : title}
			</AlertTitle>
			<AlertDescription>
				<p>{describeError(error).message}</p>
				{onRetry && (
					<Button type="button" size="sm" variant="outline" className="mt-1" disabled={retrying} onClick={onRetry}>
						{retrying ? 'Retrying…' : 'Retry'}
					</Button>
				)}
			</AlertDescription>
		</Alert>
	);
}
