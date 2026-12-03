import { Table } from '@/components/ui/table';
import { ComponentProps } from 'react';

export function PricingTable({ children, ...props }: Pick<ComponentProps<'table'>, 'aria-label' | 'children'>) {
	return (
		<Table
			{...props}
			containerTabIndex={0}
			containerClassName="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
			className="[&>thead>tr>th]:pr-4 [&>tbody>tr>td]:pr-4"
		>
			{children}
		</Table>
	);
}
