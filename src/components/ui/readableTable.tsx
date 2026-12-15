import { Table } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { type ComponentProps, type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';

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

/** Named by a caption only screen readers see (`label`), or by an element already on the page (`aria-labelledby`). */
type Naming = { label: string; 'aria-labelledby'?: never } | { label?: never; 'aria-labelledby': string };

/**
 * Whether the region scrolls sideways, so a keyboard needs a stop on it. Read when the region or its table changes size,
 * never on a render. Assumed until the first reading, and kept where there is no `ResizeObserver`.
 */
function useOverflows() {
	const region = useRef<HTMLDivElement>(null);
	const [overflows, setOverflows] = useState(true);
	useEffect(() => {
		const element = region.current;
		if (!element || typeof ResizeObserver === 'undefined') { return; }
		const observer = new ResizeObserver(() => setOverflows(element.scrollWidth > element.clientWidth));
		observer.observe(element);
		const table = element.querySelector('table');
		if (table) { observer.observe(table); }
		return () => observer.disconnect();
	}, []);
	return { region, overflows };
}

/**
 * A read-only table whose columns never touch: the Hosts page's cell gutters, rows aligned to the top so a wrapped cell
 * reads with its row, and a bordered scroll region named like the table, with a shadow at an edge that hides more
 * columns and a keyboard stop while it has any. The bare `Table` primitives have no gutters; this is for tables that
 * are not a `DataTable`. Cells stay on one line unless a cell opts into wrapping (`columnClass`, `WrappedText`).
 */
export function ReadableTable(
	{ label, 'aria-labelledby': labelledBy, className, children, ...props }:
		& Naming
		& Omit<ComponentProps<'table'>, 'aria-labelledby'>,
) {
	const captionId = useId();
	const { region, overflows } = useOverflows();
	const name = labelledBy ?? captionId;
	return (
		<div
			ref={region}
			role="region"
			aria-labelledby={name}
			// Reachable by keyboard so a narrow screen can scroll it without a pointer.
			tabIndex={overflows ? 0 : undefined}
			className="overflow-x-auto rounded-md border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
			style={SCROLL_CUES}
		>
			<Table
				containerClassName="overflow-x-visible"
				className={cn('[&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:px-3 [&_th]:py-2', className)}
				aria-labelledby={labelledBy}
				{...props}
			>
				{label !== undefined && <caption id={captionId} className="sr-only">{label}</caption>}
				{children}
			</Table>
		</div>
	);
}

export interface ColumnLayout {
	align?: 'start' | 'end';
	/**
	 * Dates, versions and counts stay on one line (`none`, the default). Prose wraps (`words`), a name in a narrower
	 * column (`name`), each inside `WrappedText`. An ID stays on one line in a monospace face (`id`).
	 */
	wrap?: 'none' | 'words' | 'name' | 'id';
}

/** A column's classes, for its header and each of its cells. */
export const columnClass = ({ align, wrap }: ColumnLayout) =>
	cn(
		align === 'end' && 'text-right',
		wrap === 'words' || wrap === 'name' ? 'whitespace-normal' : 'whitespace-nowrap',
		wrap === 'id' && 'font-mono text-xs',
	);

/** Long text in a wrapping column, kept to a width that reads: a name's narrower than prose's. */
export function WrappedText({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
	return (
		<div className={cn('whitespace-normal break-words', narrow ? 'max-w-64 min-w-32' : 'max-w-md min-w-48')}>
			{children}
		</div>
	);
}
