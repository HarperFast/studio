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

/** `lineData` spares a run when the caller already has the one for the band's line. */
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
	const columns = [band.lower, band.line, band.upper, ...(spec.quantileSelector?.fields ?? [])];
	if (!rowsCarryTheSame(columns, records)) { return data; }
	// The same rows went into each run, so their series and points line up by index.
	const lower = run(band.lower).series;
	const upper = run(band.upper).series;
	const names = { lower: band.lower.label, line: band.line.label, upper: band.upper.label };
	return {
		...data,
		series: data.series.map((s, i) => {
			const points = s.points.map((p, j): SeriesPoint => {
				const from = lower[i]?.points[j].y ?? null;
				const to = upper[i]?.points[j].y ?? null;
				return { ...p, band: from === null || to === null ? null : [from, to] };
			});
			return points.some((p) => p.band) ? { ...s, points, band: names } : s;
		}),
	};
}

/** The pipeline skips a row without the column it averages. Percentiles averaged
 *  over different rows can cross, rank other paths into `Other`, or draw other
 *  lines. Harper writes a row's percentiles together, so this holds for its rows. */
function rowsCarryTheSame(columns: PercentileColumn[], records: AnalyticsDataPoint[]): boolean {
	let expected = 0;
	return records.every((record) => {
		const carried = columns.reduce((bits, { field }, i) => typeof record[field] === 'number' ? bits | 1 << i : bits, 0);
		expected ||= carried;
		return !carried || carried === expected;
	});
}
