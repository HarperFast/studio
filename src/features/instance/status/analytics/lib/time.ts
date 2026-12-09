const axisFormatter = new Intl.DateTimeFormat(undefined, {
	hour: 'numeric',
	minute: '2-digit',
});

const tooltipFormatter = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
	second: '2-digit',
});

const rangeFormatter = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
});

const tzFormatter = new Intl.DateTimeFormat(undefined, {
	timeZoneName: 'short',
});

export function formatAxisTick(timestamp: number): string {
	return axisFormatter.format(new Date(timestamp));
}

const DAY_MS = 24 * 60 * 60 * 1000;

const datedAxisFormatter = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
});

const dateAxisFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/**
 * Tick labels for a time axis `spanMs` wide: the time of day under a day, as {@link formatAxisTick} writes
 * it; from a day the date as well, so ticks a day apart (the ends of a day's window) don't read alike;
 * past a week the date alone.
 */
export function axisTickFormatter(spanMs: number): (timestamp: number) => string {
	if (spanMs < DAY_MS) {
		return formatAxisTick;
	}
	const formatter = spanMs <= 7 * DAY_MS ? datedAxisFormatter : dateAxisFormatter;
	return (timestamp) => formatter.format(new Date(timestamp));
}

export function formatTooltipTime(timestamp: number): string {
	return tooltipFormatter.format(new Date(timestamp));
}

export function formatTimeRange(startTime: number, endTime: number): string {
	const start = rangeFormatter.format(new Date(startTime));
	const end = rangeFormatter.format(new Date(endTime));
	return `${start} – ${end}`;
}

export function getTimezoneAbbr(): string {
	const parts = tzFormatter.formatToParts(new Date());
	const tz = parts.find((p) => p.type === 'timeZoneName');
	return tz?.value ?? 'UTC';
}
