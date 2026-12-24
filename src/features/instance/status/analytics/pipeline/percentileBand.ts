import type {
	AnalyticsDataPoint,
	MetricSpec,
	PercentileColumn,
	SeriesData,
	SeriesPoint,
	TimeRange,
} from '../types/analytics';
import { runPipeline, type RunPipelineOptions } from './pipeline';

/** `spec` drawing `column` instead of the percentile it names. */
export function withPercentile(spec: MetricSpec, column: PercentileColumn): MetricSpec {
	if (spec.series.kind !== 'groupBy') { return spec; }
	const { field, label } = column;
	return { ...spec, series: { ...spec.series, field: { ...spec.series.field, field, label } } };
}

/** `runPipeline`, with every series carrying the range of the spec's `percentileBand`.
 *  A series whose rows lack either edge comes back without a band. */
export function runPercentileBand(
	spec: MetricSpec,
	records: AnalyticsDataPoint[],
	window: TimeRange,
	nodes: string[],
	options?: RunPipelineOptions,
): SeriesData {
	const band = spec.percentileBand;
	if (!band) { return runPipeline(spec, records, window, nodes, options); }
	const run = (column: PercentileColumn) => runPipeline(withPercentile(spec, column), records, window, nodes, options);
	const data = run(band.line);
	const lower = valuesBySeries(run(band.lower));
	const upper = valuesBySeries(run(band.upper));
	const names = { lower: band.lower.label, line: band.line.label, upper: band.upper.label };
	return {
		...data,
		series: data.series.map((s) => {
			const points = s.points.map((p): SeriesPoint => {
				const from = lower.get(s.key)?.get(p.x) ?? null;
				const to = upper.get(s.key)?.get(p.x) ?? null;
				return { ...p, band: from === null || to === null ? null : [from, to] };
			});
			return points.some((p) => p.band) ? { ...s, points, band: names } : s;
		}),
	};
}

function valuesBySeries(data: SeriesData): Map<string, Map<number, number | null>> {
	return new Map(data.series.map((s) => [s.key, new Map(s.points.map((p) => [p.x, p.y]))]));
}
