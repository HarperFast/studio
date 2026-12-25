import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { CircleHelp } from 'lucide-react';
import { useId } from 'react';

/** How many instances an update or restart takes out together. Nothing to choose, so nothing shown, when only one fits. */
export function InstancesAtATime({ value, max, onChange, className }: {
	value: number;
	max: number;
	onChange: (value: number) => void;
	className?: string;
}) {
	const id = useId();
	if (max <= 1) { return null; }
	return (
		<div className={cn('grid gap-2', className)}>
			<div className="flex items-center gap-1.5 pb-1">
				<Label htmlFor={id}>Instances at a time</Label>
				<Tooltip>
					<TooltipTrigger asChild>
						<button
							type="button"
							aria-label="About instances at a time"
							className="rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
						>
							<CircleHelp className="size-3.5" aria-hidden="true" />
						</button>
					</TooltipTrigger>
					<TooltipContent className="max-w-xs text-left">
						Higher is faster, but fewer instances handle traffic while each group is out. The maximum is half the
						running instances.
					</TooltipContent>
				</Tooltip>
			</div>
			<Select value={String(Math.min(value, max))} onValueChange={(next) => onChange(Number(next))}>
				<SelectTrigger id={id} className="w-[4.5rem]">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{Array.from({ length: max }, (_, index) => index + 1).map((size) => (
						<SelectItem key={size} value={String(size)}>{size}</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}
