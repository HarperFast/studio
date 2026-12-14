import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { describeError } from '@/react-query/queryClient';

/** A failed request shown beside the control that sent it, in the words central manager chose for customers. */
export function ServerRefusal({ title, error }: { title: string; error: unknown }) {
	return (
		<Alert variant="destructive">
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription>{describeError(error).message}</AlertDescription>
		</Alert>
	);
}
