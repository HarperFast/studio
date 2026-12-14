// Central manager words upgrade times, and the notices about them, in UTC; Studio shows them the same way, zone named.
const FULL = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	weekday: 'short',
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

const COMPACT = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

const CLOCK = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

/** An instant from an ISO string, epoch milliseconds or a Date; null when absent or unreadable. */
export function toInstant(value: string | number | Date | null | undefined): Date | null {
	if (value === null || value === undefined || value === '') { return null; }
	const date = value instanceof Date ? value : new Date(value);
	return Number.isFinite(date.getTime()) ? date : null;
}

/** "Tue, Dec 8, 2026, 15:00 UTC", or an em dash for no time. */
export function formatUtc(value: string | number | Date | null | undefined): string {
	const date = toInstant(value);
	return date ? `${FULL.format(date)} UTC` : '—';
}

/** "Dec 8, 2026, 15:00", for a table whose heading names the zone. */
export function formatUtcCompact(value: string | number | Date | null | undefined): string {
	const date = toInstant(value);
	return date ? COMPACT.format(date) : '—';
}

/** "15:04 UTC": when something was last read, the same day. */
export function formatUtcClock(value: string | number | Date | null | undefined): string {
	const date = toInstant(value);
	return date ? `${CLOCK.format(date)} UTC` : '—';
}
