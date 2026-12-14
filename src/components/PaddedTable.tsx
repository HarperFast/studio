import { Table } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { ComponentProps, ReactNode } from 'react';

/**
 * A plain `Table` with gutters between cells, top-aligned rows and a scroll container a keyboard can reach. The `Table`
 * primitive leaves padding to its callers, so tables that set none ran their columns together. Name it from its heading
 * with `aria-labelledby`.
 */
export function PaddedTable({ className, ...props }: ComponentProps<'table'>) {
	return (
		<Table
			{...props}
			containerTabIndex={0}
			containerClassName="rounded-md bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:bg-black-dark"
			className={cn(
				'[&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:px-3 [&_th]:py-2 [&_th]:align-bottom',
				className,
			)}
		/>
	);
}

/** How a column lays out: counts and actions align to the end, and only prose wraps. */
export interface ColumnLayout {
	align?: 'start' | 'end';
	/** `words`: prose such as a reason, wrapped at word boundaries inside a bounded width. Everything else stays on one line. */
	wrap?: 'none' | 'words';
}

export const columnClass = ({ align, wrap }: ColumnLayout) =>
	cn(align === 'end' && 'text-right', wrap === 'words' ? 'whitespace-normal' : 'whitespace-nowrap');

/** A cell's prose, wrapped at word boundaries within a readable width; a token longer than the width still breaks. */
export function WrappedText({ children }: { children: ReactNode }) {
	return <div className="max-w-md min-w-48 whitespace-normal break-words">{children}</div>;
}
