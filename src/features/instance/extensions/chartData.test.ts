import { readChartPoints, readTime } from '@/features/instance/extensions/chartData';
import { EXTENSION_ROW_LIMIT } from '@/features/instance/extensions/dataSource';
import { NODE_PALETTE } from '@/features/instance/status/analytics/lib/nodeColors';
import { describe, expect, it } from 'vitest';

describe('readTime', () => {
	it.each<[string, unknown, number]>([
		['epoch milliseconds', 1_765_000_000_000, 1_765_000_000_000],
		['an ISO 8601 time in UTC', '2026-12-08T10:00:00Z', Date.UTC(2026, 11, 8, 10)],
		['an ISO 8601 time with an offset', '2026-12-08T10:00:00+05:30', Date.UTC(2026, 11, 8, 4, 30)],
		['an ISO 8601 time with milliseconds', '2026-12-08T10:00:00.123Z', Date.UTC(2026, 11, 8, 10, 0, 0, 123)],
		['an ISO 8601 time to the minute', '2026-12-08T10:00Z', Date.UTC(2026, 11, 8, 10)],
		[
			"microseconds, as Python's isoformat() and Postgres write them",
			'2026-12-08T10:00:00.123456+00:00',
			Date.UTC(2026, 11, 8, 10, 0, 0, 123),
		],
		[
			"nanoseconds, as Go's RFC3339Nano writes them",
			'2026-12-08T10:00:00.999999999Z',
			Date.UTC(2026, 11, 8, 10, 0, 0, 999),
		],
		['a tenth of a second', '2026-12-08T10:00:00.1Z', Date.UTC(2026, 11, 8, 10, 0, 0, 100)],
		['an offset without a colon', '2026-12-08T10:00:00+0530', Date.UTC(2026, 11, 8, 4, 30)],
		['an ISO 8601 date, as midnight UTC', '2026-12-08', Date.UTC(2026, 11, 8)],
		// As ECMAScript reads it, and Python's isoformat() writes a naive datetime.
		[
			"a time without an offset, in the viewer's time zone",
			'2026-12-08T10:00:00.123456',
			new Date(2026, 11, 8, 10, 0, 0, 123).getTime(),
		],
		['a leap day', '2028-02-29', Date.UTC(2028, 1, 29)],
		['the last time a Date holds', 8.64e15, 8.64e15],
		// Not recognised as seconds: a number is always milliseconds, as the docs say.
		['epoch seconds, as milliseconds', 1_765_000_000, 1_765_000_000],
	])('reads %s', (_label, value, time) => {
		expect(readTime(value)).toBe(time);
	});

	it.each<[string, unknown]>([
		['a label Date.parse reads as 2001', 'build 7'],
		['another such label', 'week 3'],
		['a host name', 'node-3'],
		['a number as text', '12'],
		['text that is no date', 'yesterday-ish'],
		['epoch nanoseconds, past what a Date holds', 1_765_000_000_000_000_000],
		['a sentinel past what a Date holds', Number.MAX_SAFE_INTEGER],
		['an ISO date out of range', '2026-13-45'],
		['a day its month lacks, which Date rolls into the next', '2026-02-30'],
		['a leap day in a common year', '2026-02-29'],
		['an hour past the day', '2026-12-08T24:00:00Z'],
		['a space before the time, which engines read differently', '2026-12-08 10:00:00Z'],
		['ten digits of a second', '2026-12-08T10:00:00.1234567890Z'],
		['a fraction without seconds', '2026-12-08T10:00.5Z'],
		['an offset of hours alone', '2026-12-08T10:00:00+05'],
		['an offset past a day', '2026-12-08T10:00:00+25:00'],
		["toUTCString()'s form", 'Tue, 08 Dec 2026 10:00:00 GMT'],
		['nothing', undefined],
		['null', null],
		['a boolean', true],
		['a map', { at: 1 }],
		['infinity', Number.POSITIVE_INFINITY],
	])('has no time for %s', (_label, value) => {
		expect(readTime(value)).toBeUndefined();
	});
});

describe('readChartPoints', () => {
	const chart = {
		x: 'time',
		series: [{ attribute: 'live', label: 'Live' }, { attribute: 'peak.value', label: 'Peak' }],
	};

	it('draws one point per record, oldest first, keying series by position, each in its own colour', () => {
		const { data, skipped, repeated, truncated } = readChartPoints([
			{ time: 3_000, live: 30, 'peak.value': 31 },
			{ time: '1970-01-01T00:00:01Z', live: 10, 'peak.value': 11 },
			{ time: 2_000, live: 20, 'peak.value': 21 },
		], chart);
		expect(data.series).toEqual([
			{
				key: 's0',
				label: 'Live',
				color: NODE_PALETTE[0],
				points: [{ x: 1_000, y: 10 }, { x: 2_000, y: 20 }, { x: 3_000, y: 30 }],
			},
			{
				key: 's1',
				label: 'Peak',
				color: NODE_PALETTE[1],
				points: [{ x: 1_000, y: 11 }, { x: 2_000, y: 21 }, { x: 3_000, y: 31 }],
			},
		]);
		expect([skipped, repeated, truncated]).toEqual([0, 0, false]);
	});

	it('leaves a gap for a value that is not a number, and never reads one from Object', () => {
		const { data } = readChartPoints([
			{ time: 1, live: '12' },
			{ time: 2, live: null },
			{ time: 3, live: { count: 4 } },
			{ time: 4 },
		], { x: 'time', series: [{ attribute: 'live', label: 'Live' }, { attribute: 'toString', label: 'Odd' }] });
		expect(data.series[0].points.map((point) => point.y)).toEqual([null, null, null, null]);
		expect(data.series[1].points.map((point) => point.y)).toEqual([null, null, null, null]);
	});

	it('counts the records it leaves out for having no time it can read', () => {
		const { data, skipped } = readChartPoints([
			{ time: 1, live: 1 },
			{ time: 'soon', live: 2 },
			{ live: 3 },
			{ constructor: 4, live: 4 },
			{ time: 1_765_000_000_000_000_000, live: 5 },
		], chart);
		expect(data.series[0].points).toEqual([{ x: 1, y: 1 }]);
		expect(skipped).toBe(4);
	});

	it('draws only the last of the records sharing a time, counting the rest', () => {
		const { data, repeated } = readChartPoints([
			{ time: 1, live: 1 },
			{ time: 2, live: 2 },
			{ time: 1, live: 10 },
			{ time: '1970-01-01T00:00:00.001Z', live: 100 },
		], chart);
		expect(data.series[0].points).toEqual([{ x: 1, y: 100 }, { x: 2, y: 2 }]);
		expect(repeated).toBe(2);
	});

	it('draws at most the row limit of points, the latest, and says it left some out', () => {
		const records = Array.from({ length: EXTENSION_ROW_LIMIT + 5 }, (_, index) => ({ time: index, live: index }));
		const { data, truncated } = readChartPoints(records.reverse(), chart);
		expect(data.series[0].points).toHaveLength(EXTENSION_ROW_LIMIT);
		expect(data.series[0].points[0]).toEqual({ x: 5, y: 5 });
		expect(truncated).toBe(true);
	});

	it.each<[string, (count: number) => number[]]>([
		['newest first', (count) => Array.from({ length: count }, (_, index) => count - 1 - index)],
		['oldest first', (count) => Array.from({ length: count }, (_, index) => index)],
		['shuffled', (count) => Array.from({ length: count }, (_, index) => (index * 7_919) % count)],
	])('draws the latest by time of a long answer %s', (_label, order) => {
		const count = 20_000;
		const { data, truncated } = readChartPoints(order(count).map((time) => ({ time, live: time })), chart);
		const points = data.series[0].points;
		expect(points).toHaveLength(EXTENSION_ROW_LIMIT);
		expect(points[0]).toEqual({ x: count - EXTENSION_ROW_LIMIT, y: count - EXTENSION_ROW_LIMIT });
		expect(points.at(-1)).toEqual({ x: count - 1, y: count - 1 });
		expect(points.every((point, index) => !index || point.x > points[index - 1].x)).toBe(true);
		expect(truncated).toBe(true);
	});

	it('keeps the last of records sharing a time among the latest, however full the window', () => {
		const records = Array.from({ length: EXTENSION_ROW_LIMIT }, (_, index) => ({ time: index, live: index }));
		const { data, repeated, truncated } = readChartPoints(
			[...records, { time: 0, live: -1 }, { time: 1, live: -2 }, { time: 5_000, live: 5 }],
			chart,
		);
		// Times 0 and 1 were each repeated; then 0, the earliest, gave way to 5,000, so only 1's repeat counts.
		expect(data.series[0].points[0]).toEqual({ x: 1, y: -2 });
		expect(data.series[0].points.at(-1)).toEqual({ x: 5_000, y: 5 });
		expect([repeated, truncated]).toEqual([1, true]);
	});
});
