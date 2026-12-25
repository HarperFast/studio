import { HttpMethod } from '@/features/instance/apis/explorer/types';
import { cn } from '@/lib/cn';

// Borders and tints use the design-system hues (src/index.css). Their text needs a darker shade in light
// mode and usually a lighter one in dark mode: 700 is too light on the selected endpoint's row, and
// `blue-300` too dark on a dark card.
const METHOD_CLASSES: Record<HttpMethod, string> = {
	get: 'text-blue-800 dark:text-blue-200 border-blue/40 bg-blue/10',
	post: 'text-emerald-800 dark:text-emerald-300 border-green/40 bg-green/10',
	put: 'text-amber-800 dark:text-yellow border-yellow/40 bg-yellow/10',
	patch: 'text-fuchsia-800 dark:text-fuchsia-300 border-pink/40 bg-pink/10',
	delete: 'text-red-800 dark:text-red-300 border-red/40 bg-red/10',
	options: 'text-muted-foreground border-border bg-muted',
	head: 'text-muted-foreground border-border bg-muted',
	trace: 'text-muted-foreground border-border bg-muted',
};

export function MethodBadge({ method, className }: { method: HttpMethod; className?: string }) {
	return (
		<span
			className={cn(
				'inline-flex shrink-0 items-center justify-center rounded-md border font-mono text-[0.68rem] font-bold uppercase tracking-wide',
				'min-w-14 px-1.5 py-0.5',
				METHOD_CLASSES[method],
				className,
			)}
		>
			{method}
		</span>
	);
}
