import { Table } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { ComponentProps, ReactNode } from 'react';

/** The `Table` primitive leaves padding to its callers; this is the padded, keyboard-scrollable one for reports. */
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

export interface ColumnLayout {
	align?: 'start' | 'end';
	/** Only prose and names wrap, a name in a narrower column; dates, versions and ids stay on one line. */
	wrap?: 'none' | 'words' | 'name';
}

export const columnClass = ({ align, wrap }: ColumnLayout) =>
	cn(align === 'end' && 'text-right', wrap === 'words' || wrap === 'name' ? 'whitespace-normal' : 'whitespace-nowrap');

export function WrappedText({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
	return (
		<div className={cn('whitespace-normal break-words', narrow ? 'max-w-64 min-w-32' : 'max-w-md min-w-48')}>
			{children}
		</div>
	);
}
