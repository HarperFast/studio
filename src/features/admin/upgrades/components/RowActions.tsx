import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdownMenu';
import { EllipsisVerticalIcon } from 'lucide-react';

export interface RowAction {
	label: string;
	onSelect: () => void;
	destructive?: boolean;
}

/** A row's actions behind one "⋮" button, so they never widen the table or stack the row; each opens a dialog. */
export function RowActions({ label, actions }: { label: string; actions: RowAction[] }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon" className="size-8" aria-label={label}>
					<EllipsisVerticalIcon />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{actions.map((action) => (
					<DropdownMenuItem
						key={action.label}
						variant={action.destructive ? 'destructive' : 'default'}
						onSelect={action.onSelect}
					>
						{action.label}…
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
