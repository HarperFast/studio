import type {
	AnalyticsDataPoint,
	MetricSpec,
	PercentileColumn,
	SeriesData,
	SeriesPoint,
	TimeRange,
} from '../types/analytics';
import { runPipeline, type RunPipelineOptions } from './pipeline';

export function withPercentile(spec: MetricSpec, column: PercentileColumn): MetricSpec {
	if (spec.series.kind !== 'groupBy') { return spec; }
	const { field, label } = column;
	return { ...spec, series: { ...spec.series, field: { ...spec.series.field, field, label } } };
}

/** `runPipeline`, with the range of the spec's `percentileBand` on every series
 *  that has one. `lineData` is the run for the band's line, when the caller has it. */
export function runPercentileBand(
	spec: MetricSpec,
	records: AnalyticsDataPoint[],
	window: TimeRange,
	nodes: string[],
	options?: RunPipelineOptions,
	lineData?: SeriesData,
): SeriesData {
	const band = spec.percentileBand;
	if (!band) { return runPipeline(spec, records, window, nodes, options); }
	const run = (column: PercentileColumn) => runPipeline(withPercentile(spec, column), records, window, nodes, options);
	const data = lineData ?? run(band.line);
	const lower = pointsBySeries(run(band.lower));
	const upper = pointsBySeries(run(band.upper));
	const names = { lower: band.lower.label, line: band.line.label, upper: band.upper.label };
	return {
		...data,
		series: data.series.map((s) => {
			const points = s.points.map((p): SeriesPoint => {
				const from = edgeAt(p, lower.get(s.key));
				const to = edgeAt(p, upper.get(s.key));
				return { ...p, band: from === null || to === null ? null : [from, to] };
			});
			return points.some((p) => p.band) ? { ...s, points, band: names } : s;
		}),
	};
}

type PointsByTime = Map<number, SeriesPoint>;

function pointsBySeries(data: SeriesData): Map<string, PointsByTime> {
	return new Map(data.series.map((s) => [s.key, new Map(s.points.map((p) => [p.x, p]))]));
}

/** The pipeline skips rows without the column it averages. An edge averaged over
 *  other rows than the line could cross it, so it counts as missing. */
function edgeAt(line: SeriesPoint, edge: PointsByTime | undefined): number | null {
	const point = edge?.get(line.x);
	return point && point.count === line.count ? point.y : null;
}
