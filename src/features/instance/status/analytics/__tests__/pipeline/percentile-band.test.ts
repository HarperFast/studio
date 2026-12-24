import { describe, expect, it } from 'vitest';
import { seriesLines } from '../../lib/seriesLines';
import { specRegistry } from '../../pipeline/index';
import { runPercentileBand } from '../../pipeline/percentileBand';
import { runPipeline } from '../../pipeline/pipeline';
import { wrapperMetrics } from '../../pipeline/wrapperMetrics';
import type { AnalyticsDataPoint, TimeRange } from '../../types/analytics';

const spec = wrapperMetrics['duration'].spec;
const window: TimeRange = { startTime: 0, endTime: 1_000_000 };

function row(over: Partial<AnalyticsDataPoint>): AnalyticsDataPoint {
	return {
		time: 60_000,
		node: 'n1',
		path: '/orders',
		median: 4,
		p95: 20,
		p99: 80,
		count: 100,
		period: 60_000,
		...over,
	};
}

describe('percentileBand on the specs', () => {
	it('is declared by the request and database latency panels only', () => {
		const banded = Object.keys(specRegistry).filter((metric) => specRegistry[metric].spec.percentileBand);
		expect(banded.sort()).toEqual(['db-message', 'db-read', 'db-write', 'duration', 'transfer']);
	});
});

describe('runPercentileBand', () => {
	it('puts p95 on the line and p50 to p99 in the band, weighted by count like any other percentile', () => {
		const records = [row({}), row({ median: 8, p95: 40, p99: 120, count: 300 })];
		const [series] = runPercentileBand(spec, records, window, ['n1'], { perNode: true }).series;
		expect(series.points).toEqual([{ x: 60_000, y: 35, count: 400, band: [7, 110] }]);
		expect(series.band).toEqual({ lower: 'p50', line: 'p95', upper: 'p99' });
	});

	it.each([
		['one row lacks an edge', [row({}), row({ median: 500, p95: 600, p99: undefined })]],
		['the counts match by chance', [
			row({ median: undefined, p99: undefined }),
			row({ median: 500, p95: undefined, p99: 800 }),
		]],
		['one row has an edge that is not a number', [row({}), row({ p99: Number.NaN })]],
		['one row lacks a percentile only the picker offers', [row({ p90: 12 }), row({ time: 120_000 })]],
	])('draws the line alone when rows carry different percentiles: %s', (_, records) => {
		expect(runPercentileBand(spec, records, window, ['n1'])).toEqual(runPipeline(spec, records, window, ['n1']));
	});

	it('bands around a row without any percentile', () => {
		const empty = row({ time: 120_000, median: undefined, p95: undefined, p99: undefined });
		const [series] = runPercentileBand(spec, [row({}), empty, row({ time: 180_000 })], window, ['n1']).series;
		expect(series.points.map((p) => [p.x, p.band])).toEqual([[60_000, [4, 80]], [180_000, [4, 80]]]);
	});

	it('bands every path and Other', () => {
		const records = Array.from({ length: 12 }, (_, i) => row({ path: `/p${i}`, p99: 80 + i, count: 1000 - i }));
		const { series } = runPercentileBand(spec, records, window, ['n1']);
		expect(series.map((s) => s.key)).toEqual([...records.slice(0, 10).map((r) => r.path), 'Other']);
		expect(series.slice(0, 3).map((s) => s.points[0].band)).toEqual([[4, 80], [4, 81], [4, 82]]);
		expect(series[10].points[0].band?.[1]).toBeCloseTo(90.5, 1);
	});

	it('gives the same band when handed the run for its line', () => {
		const records = [row({}), row({ time: 120_000, p95: 30 })];
		const lineData = runPipeline(spec, records, window, ['n1']);
		expect(runPercentileBand(spec, records, window, ['n1'], undefined, lineData)).toEqual(
			runPercentileBand(spec, records, window, ['n1']),
		);
	});

	it('returns a plain series when no row has both edges', () => {
		const records = [row({ median: undefined })];
		const { series } = runPercentileBand(spec, records, window, ['n1']);
		expect(series).toEqual(runPipeline(spec, records, window, ['n1']).series);
	});

	it('runs a spec without a band as it is', () => {
		const plain = wrapperMetrics['cache-resolution'].spec;
		expect(runPercentileBand(plain, [row({})], window, ['n1'])).toEqual(
			runPipeline(plain, [row({})], window, ['n1']),
		);
	});
});

describe('seriesLines', () => {
	it('lists p50, p95 and p99 of a banded series, and a plain series as its own line', () => {
		const [banded] = runPercentileBand(spec, [row({})], window, ['n1'], { perNode: true }).series;
		expect(seriesLines({ ...banded, label: 'n1' }).map((l) => [l.name, l.value(banded.points[0])])).toEqual([
			['p50 · n1', 4],
			['p95 · n1', 20],
			['p99 · n1', 80],
		]);
		const plain = { key: 'a', label: 'A', points: [{ x: 1, y: 2 }] };
		expect(seriesLines(plain).map((l) => [l.name, l.value(plain.points[0])])).toEqual([['A', 2]]);
	});
});
