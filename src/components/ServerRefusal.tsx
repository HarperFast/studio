import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { isUnknownWriteOutcome, OUTCOME_UNKNOWN_TITLE } from '@/integrations/api/unansweredWrite';
import { describeError } from '@/react-query/queryClient';

/**
 * A failed request shown beside the control that sent it, in the words central manager chose for customers. A write
 * that got no verdict is never headed as failed: it may have landed.
 */
export function ServerRefusal({ title, error }: { title: string; error: unknown }) {
	return (
		<Alert variant="destructive">
			<AlertTitle>{isUnknownWriteOutcome(error) ? OUTCOME_UNKNOWN_TITLE : title}</AlertTitle>
			<AlertDescription>{describeError(error).message}</AlertDescription>
		</Alert>
	);
}
