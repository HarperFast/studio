import { formatUtc, formatUtcCompact, toInstant } from '@/lib/utcTime';

/**
 * One upgrade or notice time: in full ("Tue, Dec 8, 2026, 15:00 UTC"), or with `compact` the short form for a table
 * whose heading names the zone, the full value kept as its title.
 */
export function UtcTime(
	{ value, compact = false, className }: {
		value: string | number | null | undefined;
		compact?: boolean;
		className?: string;
	},
) {
	const date = toInstant(value);
	if (!date) { return <span className={className}>—</span>; }
	return (
		<time dateTime={date.toISOString()} title={compact ? formatUtc(date) : undefined} className={className}>
			{compact ? formatUtcCompact(date) : formatUtc(date)}
		</time>
	);
}
