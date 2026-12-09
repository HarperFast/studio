import { readChartPoints, readTime } from '@/features/instance/extensions/chartData';
import { EXTENSION_ROW_LIMIT } from '@/features/instance/extensions/dataSource';
import { describe, expect, it } from 'vitest';

describe('readTime', () => {
	it('reads epoch milliseconds and date strings', () => {
		expect(readTime(1_765_000_000_000)).toBe(1_765_000_000_000);
		expect(readTime('2026-12-08T10:00:00Z')).toBe(Date.UTC(2026, 11, 8, 10));
	});

	it.each<[string, unknown]>([
		['text that is no date', 'yesterday-ish'],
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

	it('draws one point per record, oldest first, keying series by position', () => {
		const { data, skipped, truncated } = readChartPoints([
			{ time: 3_000, live: 30, 'peak.value': 31 },
			{ time: '1970-01-01T00:00:01Z', live: 10, 'peak.value': 11 },
			{ time: 2_000, live: 20, 'peak.value': 21 },
		], chart);
		expect(data.series).toEqual([
			{ key: 's0', label: 'Live', points: [{ x: 1_000, y: 10 }, { x: 2_000, y: 20 }, { x: 3_000, y: 30 }] },
			{ key: 's1', label: 'Peak', points: [{ x: 1_000, y: 11 }, { x: 2_000, y: 21 }, { x: 3_000, y: 31 }] },
		]);
		expect(skipped).toBe(0);
		expect(truncated).toBe(false);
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
		], { ...chart, x: 'time' });
		expect(data.series[0].points).toEqual([{ x: 1, y: 1 }]);
		expect(skipped).toBe(3);
	});

	it('draws at most the row limit of points, the latest, and says it left some out', () => {
		const records = Array.from({ length: EXTENSION_ROW_LIMIT + 5 }, (_, index) => ({ time: index, live: index }));
		const { data, truncated } = readChartPoints(records.reverse(), chart);
		expect(data.series[0].points).toHaveLength(EXTENSION_ROW_LIMIT);
		expect(data.series[0].points[0]).toEqual({ x: 5, y: 5 });
		expect(truncated).toBe(true);
	});
});
