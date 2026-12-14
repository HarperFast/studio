/** The value of an `<input type="datetime-local">`: `YYYY-MM-DDTHH:mm`, a wall-clock time with no zone. */
export type WallTime = string;

export type ResolvedWallTime =
	| { kind: 'invalid' }
	| { kind: 'exact'; instant: number }
	/** The clocks skip this time in the zone (spring forward). */
	| { kind: 'gap' }
	/** The clocks pass this time twice in the zone (fall back): `first` is the earlier instant. */
	| { kind: 'repeated'; first: number; second: number };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
// The window a datetime-local input is bounded to, and what keeps Date.UTC off its two-digit-year mapping.
export const WALL_TIME_MIN = '1970-01-01T00:00';
export const WALL_TIME_MAX = '9999-12-31T23:59';

export function deviceTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

const fieldFormatters = new Map<string, Intl.DateTimeFormat>();

function zonedFields(instant: number, timeZone: string) {
	let formatter = fieldFormatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
		});
		fieldFormatters.set(timeZone, formatter);
	}
	const fields: Record<string, number> = {};
	for (const part of formatter.formatToParts(instant)) {
		if (part.type !== 'literal') { fields[part.type] = Number(part.value); }
	}
	return fields as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Minutes the zone's clocks are ahead of UTC at `instant` (New York in winter: -300). */
export function offsetMinutes(instant: number, timeZone: string): number {
	const fields = zonedFields(instant, timeZone);
	const wallAsUtc = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second);
	return Math.round((wallAsUtc - (instant - (instant % 1000))) / MINUTE_MS);
}

function pad(value: number, length = 2) {
	return String(value).padStart(length, '0');
}

export function zonedWallTime(instant: number, timeZone: string): WallTime {
	const fields = zonedFields(instant, timeZone);
	return `${pad(fields.year, 4)}-${pad(fields.month)}-${pad(fields.day)}T${pad(fields.hour)}:${pad(fields.minute)}`;
}

/**
 * The instant(s) a wall-clock time names in `timeZone`, never shifted. A candidate is the wall time read as UTC, less
 * an offset the zone uses within a day of it; it stands only if it reads back as the same wall time. No zone changes
 * its offset twice within two days, so sampling a day either side finds every offset that can apply: none standing is
 * a gap, two is a repeat.
 */
export function resolveWallTime(value: WallTime, timeZone: string): ResolvedWallTime {
	const match = WALL_TIME.exec(value);
	if (!match || value < WALL_TIME_MIN || value > WALL_TIME_MAX) {
		return { kind: 'invalid' };
	}
	const [year, month, day, hour, minute] = match.slice(1).map(Number);
	const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute);
	const normalized = new Date(wallAsUtc);
	// Date.UTC rolls Feb 30 over into March; a value that does not read back as itself names no day.
	if (
		normalized.getUTCMonth() !== month - 1 || normalized.getUTCDate() !== day || hour > 23 || minute > 59
	) {
		return { kind: 'invalid' };
	}
	const offsets = new Set(
		[wallAsUtc - DAY_MS, wallAsUtc, wallAsUtc + DAY_MS].map((at) => offsetMinutes(at, timeZone)),
	);
	const instants = [...new Set([...offsets].map((offset) => wallAsUtc - offset * MINUTE_MS))]
		.filter((instant) => zonedWallTime(instant, timeZone) === value)
		.sort((a, b) => a - b);
	if (instants.length === 0) {
		return { kind: 'gap' };
	}
	if (instants.length === 1) {
		return { kind: 'exact', instant: instants[0] };
	}
	return { kind: 'repeated', first: instants[0], second: instants[instants.length - 1] };
}

/** `UTC−05:00`, with a true minus sign; `UTC+00:00` for UTC itself. */
export function formatOffset(minutes: number): string {
	const sign = minutes < 0 ? '−' : '+';
	const absolute = Math.abs(minutes);
	return `UTC${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

const displayFormatters = new Map<string, Intl.DateTimeFormat>();

function displayFormatter(kind: 'dateTime' | 'time' | 'date', timeZone: string) {
	const key = `${kind}\u0000${timeZone}`;
	let formatter = displayFormatters.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(
			undefined,
			kind === 'dateTime'
				? {
					timeZone,
					weekday: 'short',
					month: 'short',
					day: 'numeric',
					year: 'numeric',
					hour: 'numeric',
					minute: '2-digit',
				}
				: kind === 'time'
				? { timeZone, hour: 'numeric', minute: '2-digit' }
				: { timeZone, month: 'short', day: 'numeric', year: 'numeric' },
		);
		displayFormatters.set(key, formatter);
	}
	return formatter;
}

function toInstant(value: number | string | Date): number {
	return typeof value === 'number' ? value : new Date(value).getTime();
}

/** `Tue, Feb 16, 2027, 9:00 AM (UTC−05:00)`: every shown time carries its year and offset. `—` for no valid time. */
export function formatZonedDateTime(value: number | string | Date, timeZone: string): string {
	const instant = toInstant(value);
	if (!Number.isFinite(instant)) { return '—'; }
	return `${displayFormatter('dateTime', timeZone).format(instant)} (${
		formatOffset(offsetMinutes(instant, timeZone))
	})`;
}

/**
 * `formatZonedDateTime` split where its date ends, `['Tue, Feb 16, 2027', '9:00 AM (UTC−05:00)']`, for a narrow cell
 * that shows it on two lines.
 */
export function formatZonedDateTimeLines(value: number | string | Date, timeZone: string): [string, string] {
	const instant = toInstant(value);
	if (!Number.isFinite(instant)) { return ['—', '']; }
	const parts = displayFormatter('dateTime', timeZone).formatToParts(instant);
	const timeStart = parts.findIndex((part) => part.type === 'hour' || part.type === 'dayPeriod');
	if (timeStart < 0) { return [formatZonedDateTime(instant, timeZone), '']; }
	let dateEnd = timeStart;
	while (dateEnd > 0 && parts[dateEnd - 1].type === 'literal') { dateEnd--; }
	// The time of day from `format`, as everywhere else: `formatToParts` keeps the narrow space V8's `format` drops.
	return [parts.slice(0, dateEnd).map((part) => part.value).join(''), formatZonedTimeOfDay(instant, timeZone)];
}

/** `1:30 AM (UTC−04:00)`, for telling apart the two occurrences of a repeated wall time. */
export function formatZonedTimeOfDay(value: number | string | Date, timeZone: string): string {
	const instant = toInstant(value);
	if (!Number.isFinite(instant)) { return '—'; }
	return `${displayFormatter('time', timeZone).format(instant)} (${formatOffset(offsetMinutes(instant, timeZone))})`;
}

/** `Feb 16, 2027`. */
export function formatZonedDate(value: number | string | Date, timeZone: string): string {
	const instant = toInstant(value);
	if (!Number.isFinite(instant)) { return '—'; }
	return displayFormatter('date', timeZone).format(instant);
}

export function hoursToMs(hours: number): number {
	return hours * HOUR_MS;
}
