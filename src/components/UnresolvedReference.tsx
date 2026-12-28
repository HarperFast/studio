import { useCopyTextToClipboard } from '@/hooks/useCopyToClipboard';
import { CopyIcon } from 'lucide-react';

/**
 * Something central manager named by ID that Studio cannot show by name (deleted, or out of the reader's view): a
 * readable `label` in place of the ID, which stays one click away for a support request.
 */
export function UnresolvedReference({ label, kind, reference }: { label: string; kind: string; reference: string }) {
	const copy = useCopyTextToClipboard();
	return (
		<span className="inline-flex items-center gap-1">
			<span className="text-muted-foreground">{label}</span>
			<button
				type="button"
				aria-label={`Copy the ${kind} ID`}
				title={`Copy the ${kind} ID`}
				onClick={() => copy(reference)}
				className="rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
			>
				<CopyIcon className="size-3.5" />
			</button>
		</span>
	);
}
