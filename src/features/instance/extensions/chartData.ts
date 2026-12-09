import { attributeValue } from '@/features/instance/extensions/content/displayText';
import { EXTENSION_ROW_LIMIT, type ExtensionRecord } from '@/features/instance/extensions/dataSource';
import type { ChartSection } from '@/features/instance/extensions/manifest';
import type { SeriesData } from '@/features/instance/status/analytics/types/analytics';

/**
 * `chart`: a chart section's points, read from records Studio doesn't trust: an operation's answer or a
 * table's rows. Every value is a number or a gap, so nothing from a record reaches the page as markup.
 */

export interface ChartPoints {
	data: SeriesData;
	/** Records left out because Studio couldn't read their time. */
	skipped: number;
	/** More records had a time than the chart draws; the latest {@link EXTENSION_ROW_LIMIT} are drawn. */
	truncated: boolean;
}

/** Epoch milliseconds, or a date string `Date` reads; undefined for anything else, which has no place on the axis. */
export function readTime(value: unknown): number | undefined {
	const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
	return Number.isFinite(time) ? time : undefined;
}

/**
 * One point per record with a readable time, oldest first, at most {@link EXTENSION_ROW_LIMIT}: the latest,
 * since a chart of what's happening now matters most. A series value that isn't a finite number is a gap.
 * Series are keyed by position, not attribute: Recharts reads a dotted key as a path, and `x` is its own.
 */
export function readChartPoints(
	records: readonly ExtensionRecord[],
	{ x, series }: Pick<ChartSection, 'x' | 'series'>,
): ChartPoints {
	const timed: { time: number; record: ExtensionRecord }[] = [];
	for (const record of records) {
		const time = readTime(attributeValue(record, x));
		if (time !== undefined) {
			timed.push({ time, record });
		}
	}
	timed.sort((a, b) => a.time - b.time);
	const drawn = timed.slice(-EXTENSION_ROW_LIMIT);
	return {
		data: {
			series: series.map(({ attribute, label }, index) => ({
				key: `s${index}`,
				label,
				points: drawn.map(({ time, record }) => {
					const value = attributeValue(record, attribute);
					return { x: time, y: typeof value === 'number' && Number.isFinite(value) ? value : null };
				}),
			})),
		},
		skipped: records.length - timed.length,
		truncated: timed.length > drawn.length,
	};
}
