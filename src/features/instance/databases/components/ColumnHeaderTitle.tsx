import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ColumnInfo } from '@/features/instance/databases/functions/columnInfo';

// Long enough that sweeping the pointer across the header row opens nothing.
const HOVER_DELAY_MS = 400;

/** A browse column's name, which tells its type and how Harper stores it on hover. */
export function ColumnHeaderTitle({ info }: { info: ColumnInfo }) {
	return (
		<Tooltip delayDuration={HOVER_DELAY_MS}>
			<TooltipTrigger asChild>
				<span>{info.name}</span>
			</TooltipTrigger>
			<TooltipContent side="bottom" align="start" className="flex max-w-72 flex-col gap-1 p-3 text-left">
				<span className="font-mono font-medium">
					{info.name}
					{info.type && <span className="opacity-80">: {info.type}</span>}
				</span>
				{info.notes.map((note) => <span key={note}>{note}</span>)}
			</TooltipContent>
		</Tooltip>
	);
}
