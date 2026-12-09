import { attributeValue } from '@/features/instance/extensions/content/displayText';
import { EXTENSION_ROW_LIMIT, type ExtensionRecord } from '@/features/instance/extensions/dataSource';
import type { ChartSection } from '@/features/instance/extensions/manifest';
import { NODE_PALETTE } from '@/features/instance/status/analytics/lib/nodeColors';
import type { SeriesData } from '@/features/instance/status/analytics/types/analytics';

/**
 * `chart`: a chart section's points, read from records Studio doesn't trust: an operation's answer or a
 * table's rows. Every value is a number or a gap, so nothing from a record reaches the page as markup.
 */

/**
 * The most records of an operation's answer a chart reads, its last ones: enough to find the latest
 * {@link EXTENSION_ROW_LIMIT} in an answer that isn't in order, without sorting an answer of any size.
 */
export const MAX_CHART_RECORDS = 10 * EXTENSION_ROW_LIMIT;

export interface ChartPoints {
	data: SeriesData;
	/** Records left out because Studio couldn't read their time. */
	skipped: number;
	/** Records left out because a later record in the answer has the same time. */
	repeated: number;
	/** More records had a time than the chart draws; the latest {@link EXTENSION_ROW_LIMIT} are drawn. */
	truncated: boolean;
}

/** The latest time a `Date` holds, 275,760 years from 1970; one past it can't be drawn on an axis. */
const MAX_TIME = 8.64e15;

/**
 * An ISO 8601 date, or date and time (`T` or a space between), with an optional zone. `Date.parse` alone
 * also reads labels such as "build 7" or "12" as dates, so a string must look like one first.
 */
const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Epoch milliseconds, or an ISO 8601 string, that a `Date` can hold; undefined for anything else, which has
 * no place on the axis. A number past a `Date`'s range, such as epoch nanoseconds, would otherwise break
 * the axis's labels and the whole chart with them.
 */
export function readTime(value: unknown): number | undefined {
	const time = typeof value === 'number'
		? value
		: typeof value === 'string' && ISO_8601.test(value)
		? Date.parse(value)
		: Number.NaN;
	return Number.isFinite(time) && Math.abs(time) <= MAX_TIME ? time : undefined;
}

/**
 * One point per record with a readable time, oldest first, at most {@link EXTENSION_ROW_LIMIT}: the latest,
 * since a chart of what's happening now matters most. Records sharing a time draw the last of them in the
 * answer, so a line and a stack agree. A series value that isn't a finite number is a gap. Series are keyed
 * by position, not attribute (Recharts reads a dotted key as a path, and `x` is its own), and each keeps
 * its own colour, so a stack that reorders its bands by size as it refreshes doesn't swap their colours.
 */
export function readChartPoints(
	records: readonly ExtensionRecord[],
	{ x, series }: Pick<ChartSection, 'x' | 'series'>,
): ChartPoints {
	const considered = records.length > MAX_CHART_RECORDS ? records.slice(-MAX_CHART_RECORDS) : records;
	const byTime = new Map<number, ExtensionRecord>();
	let skipped = 0;
	for (const record of considered) {
		const time = readTime(attributeValue(record, x));
		if (time === undefined) {
			skipped++;
		} else {
			byTime.set(time, record);
		}
	}
	const timed = [...byTime].sort(([a], [b]) => a - b);
	const drawn = timed.slice(-EXTENSION_ROW_LIMIT);
	return {
		data: {
			series: series.map(({ attribute, label }, index) => ({
				key: `s${index}`,
				label,
				color: NODE_PALETTE[index % NODE_PALETTE.length],
				points: drawn.map(([time, record]) => {
					const value = attributeValue(record, attribute);
					return { x: time, y: typeof value === 'number' && Number.isFinite(value) ? value : null };
				}),
			})),
		},
		skipped,
		repeated: considered.length - skipped - byTime.size,
		truncated: considered.length < records.length || timed.length > drawn.length,
	};
}
