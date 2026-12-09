import { attributeValue } from '@/features/instance/extensions/content/displayText';
import { EXTENSION_ROW_LIMIT, type ExtensionRecord } from '@/features/instance/extensions/dataSource';
import type { ChartSection } from '@/features/instance/extensions/manifest';
import { NODE_PALETTE } from '@/features/instance/status/analytics/lib/nodeColors';
import type { SeriesData } from '@/features/instance/status/analytics/types/analytics';

/**
 * `chart`: a chart section's points, read from records Studio doesn't trust: an operation's answer or a
 * table's rows. Every value is a number or a gap, so nothing from a record reaches the page as markup.
 */

export interface ChartPoints {
	data: SeriesData;
	/** Records left out because Studio couldn't read their time. */
	skipped: number;
	/** Records left out because a later record in the answer has the same time, of the times drawn. */
	repeated: number;
	/** More records had a time than the chart draws; the latest {@link EXTENSION_ROW_LIMIT} are drawn. */
	truncated: boolean;
}

/** The latest time a `Date` holds, 275,760 years from 1970; one past it can't be drawn on an axis. */
const MAX_TIME = 8.64e15;

/**
 * ECMAScript's Date Time String Format, from a full date: `YYYY-MM-DD`, then optionally `THH:mm`, `:ss`,
 * `.sss`, and `Z` or `±HH:mm`. Every browser parses exactly this alike; `Date.parse` reads much more, each
 * engine its own way (V8 takes "build 7" as a date in 2001), so a string must be this first. Two common
 * departures are read too, rewritten into it: one to nine digits of a second, which Python's `isoformat()`,
 * Postgres and Go write as six or nine, cut or padded to three; and an offset written `+HHMM`.
 */
const DATE_TIME =
	/^(?<date>(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2}))(?:T(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.(?<fraction>\d{1,9}))?)?(?<zone>Z|(?<sign>[+-])(?<offsetHour>\d{2}):?(?<offsetMinute>\d{2}))?)?$/;

/**
 * A date string in ECMAScript's format naming a real moment, rewritten into that format exactly, or
 * undefined: no 30 February, which `Date` rolls into March, so its parts are read back.
 */
function standardDateTime(value: string): string | undefined {
	const parts = DATE_TIME.exec(value)?.groups;
	if (!parts) {
		return undefined;
	}
	const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = [
		parts.year,
		parts.month,
		parts.day,
		parts.hour,
		parts.minute,
		parts.second,
		parts.offsetHour,
		parts.offsetMinute,
	].map((part) => (part === undefined ? 0 : Number(part)));
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	date.setUTCHours(hour, minute, second);
	const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
		&& date.getUTCHours() === hour && date.getUTCMinutes() === minute && date.getUTCSeconds() === second
		&& offsetHour <= 23 && offsetMinute <= 59;
	if (!real) {
		return undefined;
	}
	if (parts.hour === undefined) {
		return parts.date;
	}
	const seconds = parts.second === undefined
		? ''
		: `:${parts.second}${parts.fraction === undefined ? '' : `.${parts.fraction.slice(0, 3).padEnd(3, '0')}`}`;
	const zone = parts.sign === undefined ? parts.zone ?? '' : `${parts.sign}${parts.offsetHour}:${parts.offsetMinute}`;
	return `${parts.date}T${parts.hour}:${parts.minute}${seconds}${zone}`;
}

/**
 * Epoch milliseconds, or a date string in ECMAScript's format naming a real date, that a `Date` can hold;
 * undefined for anything else, which has no place on the axis. A number is read as milliseconds whatever
 * it holds: epoch seconds aren't recognised, and draw as January 1970. A number past a `Date`'s range, such
 * as epoch nanoseconds, would otherwise break the axis's labels and the whole chart with them.
 */
export function readTime(value: unknown): number | undefined {
	let time = Number.NaN;
	if (typeof value === 'number') {
		time = value;
	} else if (typeof value === 'string') {
		const standard = standardDateTime(value);
		time = standard === undefined ? Number.NaN : Date.parse(standard);
	}
	return Number.isFinite(time) && Math.abs(time) <= MAX_TIME ? time : undefined;
}

/** A binary min-heap of times: the earliest of those kept, found and replaced in log time. */
class EarliestFirst {
	private readonly times: number[] = [];

	get size(): number {
		return this.times.length;
	}

	get earliest(): number {
		return this.times[0];
	}

	push(time: number): void {
		const { times } = this;
		times.push(time);
		for (let index = times.length - 1; index > 0;) {
			const parent = (index - 1) >> 1;
			if (times[parent] <= times[index]) {
				break;
			}
			[times[parent], times[index]] = [times[index], times[parent]];
			index = parent;
		}
	}

	/** Replaces the earliest time with `time`, returning the one it replaced. */
	replaceEarliest(time: number): number {
		const { times } = this;
		const earliest = times[0];
		times[0] = time;
		for (let index = 0;;) {
			const left = 2 * index + 1;
			const right = left + 1;
			let least = index;
			if (left < times.length && times[left] < times[least]) {
				least = left;
			}
			if (right < times.length && times[right] < times[least]) {
				least = right;
			}
			if (least === index) {
				break;
			}
			[times[least], times[index]] = [times[index], times[least]];
			index = least;
		}
		return earliest;
	}
}

/**
 * One point per record with a readable time, oldest first, at most {@link EXTENSION_ROW_LIMIT}: the latest by
 * time, whatever order the answer is in, since a chart of what's happening now matters most. They are
 * found in one pass, keeping only that many, so an answer of any size is never sorted whole. Records sharing
 * a time draw the last of them in the answer, so a line and a stack agree. A series value that isn't a
 * finite number is a gap. Series are keyed by position, not attribute (Recharts reads a dotted key as a
 * path, and `x` is its own), and each keeps its own colour, so a stack that reorders its bands by size as
 * it refreshes doesn't swap their colours.
 */
export function readChartPoints(
	records: readonly ExtensionRecord[],
	{ x, series }: Pick<ChartSection, 'x' | 'series'>,
): ChartPoints {
	// Each time kept, with its last record and how many earlier ones it replaced.
	const kept = new Map<number, { record: ExtensionRecord; replaced: number }>();
	const times = new EarliestFirst();
	let skipped = 0;
	let truncated = false;
	for (const record of records) {
		const time = readTime(attributeValue(record, x));
		const keeping = time === undefined ? undefined : kept.get(time);
		if (time === undefined) {
			skipped++;
		} else if (keeping) {
			keeping.record = record;
			keeping.replaced++;
		} else if (times.size < EXTENSION_ROW_LIMIT) {
			times.push(time);
			kept.set(time, { record, replaced: 0 });
		} else {
			truncated = true;
			if (time > times.earliest) {
				// The earliest time leaves, with the records it replaced: they aren't drawn for being repeated.
				kept.delete(times.replaceEarliest(time));
				kept.set(time, { record, replaced: 0 });
			}
		}
	}
	const drawn = [...kept].sort(([a], [b]) => a - b);
	const repeated = drawn.reduce((count, [, { replaced }]) => count + replaced, 0);
	return {
		data: {
			series: series.map(({ attribute, label }, index) => ({
				key: `s${index}`,
				label,
				color: NODE_PALETTE[index % NODE_PALETTE.length],
				points: drawn.map(([time, { record }]) => {
					const value = attributeValue(record, attribute);
					return { x: time, y: typeof value === 'number' && Number.isFinite(value) ? value : null };
				}),
			})),
		},
		skipped,
		repeated,
		truncated,
	};
}
