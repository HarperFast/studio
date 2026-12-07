import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { formatCompactDate, formatFullTimestamp, formatRelativeTime } from '@/lib/timeText';

export function Timestamp(
	{ value, format, className }: { value: string; format: 'date' | 'relative'; className?: string },
) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<time
					dateTime={value}
					tabIndex={0}
					className={cn('rounded-sm focus-visible:outline-2 focus-visible:outline-ring', className)}
				>
					{format === 'date' ? formatCompactDate(value) : formatRelativeTime(value)}
				</time>
			</TooltipTrigger>
			<TooltipContent>{formatFullTimestamp(value)}</TooltipContent>
		</Tooltip>
	);
}
