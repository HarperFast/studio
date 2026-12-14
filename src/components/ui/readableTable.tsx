import { Table } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { type ComponentProps, type CSSProperties, useId } from 'react';

// A shadow at whichever edge has more columns past it: the covers scroll with the content and hide the shadow at an end.
const SCROLL_CUES: CSSProperties = {
	backgroundColor: 'var(--color-card)',
	backgroundImage: [
		'linear-gradient(to right, var(--color-card) 30%, transparent)',
		'linear-gradient(to left, var(--color-card) 30%, transparent)',
		'radial-gradient(farthest-side at 0 50%, rgb(0 0 0 / 0.2), transparent)',
		'radial-gradient(farthest-side at 100% 50%, rgb(0 0 0 / 0.2), transparent)',
	].join(', '),
	backgroundPosition: 'left center, right center, left center, right center',
	backgroundRepeat: 'no-repeat',
	backgroundSize: '2.5rem 100%, 2.5rem 100%, 0.875rem 100%, 0.875rem 100%',
	backgroundAttachment: 'local, local, scroll, scroll',
};

/**
 * A read-only table whose columns never touch: the Hosts page's cell gutters, rows aligned to the top so a wrapped cell
 * reads with its row, and a bordered scroll region a keyboard can reach, named by the table's caption, with a shadow at
 * an edge that hides more columns. The bare `Table` primitives have no gutters; this is for tables that are not a
 * `DataTable`. Cells stay on one line unless a cell opts into `whitespace-normal`.
 */
export function ReadableTable({ label, className, children, ...props }: { label: string } & ComponentProps<'table'>) {
	const captionId = useId();
	return (
		<div
			role="region"
			aria-labelledby={captionId}
			// Reachable by keyboard so a narrow screen can scroll it without a pointer.
			tabIndex={0}
			className="overflow-x-auto rounded-md border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
			style={SCROLL_CUES}
		>
			<Table
				containerClassName="overflow-x-visible"
				className={cn('[&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:px-3', className)}
				{...props}
			>
				<caption id={captionId} className="sr-only">{label}</caption>
				{children}
			</Table>
		</div>
	);
}
