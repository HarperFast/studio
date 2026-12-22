import { foldedRowCount } from '@/integrations/api/instance/status/getAnalytics';
import { renderBucketMs } from '../../context/timePresets';
import { PerPathRateRenderer } from '../../primitives/PerPathRateRenderer';
import type { AnalyticsDataPoint, DerivedMetricSpec, Series, SeriesData, TimeRange } from '../../types/analytics';
import { placeRateRows } from '../ratePoints';

const UNBOUNDED: TimeRange = { startTime: -Infinity, endTime: Infinity };

/**
 * Requests per second, one series per `seriesOf` key. Reads raw `count` and
 * `period` columns directly — does NOT delegate to runPipeline / FieldSpec
 * aggregator. A row's requests are a rate over the time its chart point covers
 * (ratePoints.ts), so rates add across nodes, methods and types. With no window
 * a row is a rate over its own period.
 */
function requestRateSeries(
	records: AnalyticsDataPoint[],
	window: TimeRange | undefined,
	seriesOf: (record: AnalyticsDataPoint, path: string) => string,
): Series[] {
	const { x, durationMs } = placeRateRows(
		records,
		(i) => {
			const r = records[i];
			return typeof r.path === 'string' && r.path && typeof r.time === 'number' && Number.isFinite(r.time)
				? r.time
				: null;
		},
		(r) => (typeof r.period === 'number' && Number.isFinite(r.period) && r.period > 0 ? r.period : 60000),
		{ window: window ?? UNBOUNDED, latticeMs: window && renderBucketMs(window), snap: false },
	);
	const buckets = new Map<string, Map<number, { rate: number; count: number }>>();
	for (let i = 0; i < records.length; i++) {
		if (Number.isNaN(durationMs[i])) { continue; }
		const r = records[i];
		const count = (typeof r.count === 'number' && Number.isFinite(r.count) ? r.count : 0) * foldedRowCount(r);
		const key = seriesOf(r, r.path as string);
		let perTime = buckets.get(key);
		if (!perTime) {
			perTime = new Map();
			buckets.set(key, perTime);
		}
		let entry = perTime.get(x[i]);
		if (!entry) {
			entry = { rate: 0, count: 0 };
			perTime.set(x[i], entry);
		}
		entry.rate += (count / durationMs[i]) * 1000;
		entry.count += count;
	}

	return [...buckets.entries()].map(([key, perTime]) => ({
		key,
		label: key,
		points: [...perTime.keys()].sort((a, b) => a - b).map((at) => {
			const e = perTime.get(at)!;
			return { x: at, y: e.rate, count: e.count };
		}),
	}));
}

/** Request rate per path, nodes summed. */
export function recomputeRequestRate(
	records: AnalyticsDataPoint[],
	window: TimeRange,
	_nodes: string[],
): SeriesData {
	return { series: requestRateSeries(records, window, (_r, path) => path) };
}

/** Per-node + chip-selectable variant. Selected path → one series per
 *  node showing that path's rate. No selection → one series per path
 *  (cluster aggregate; the original behavior). */
function computeForRenderer(
	records: AnalyticsDataPoint[],
	{ perNode, selectedPath, timeRange }: { perNode: boolean; selectedPath: string | null; timeRange?: TimeRange },
): SeriesData {
	const selected = selectedPath ? records.filter((r) => r.path === selectedPath) : records;
	if (perNode && selectedPath) {
		return {
			series: requestRateSeries(selected, timeRange, (r) => (typeof r.node === 'string' ? r.node : '_no_node')),
		};
	}
	return { series: requestRateSeries(selected, timeRange, (_r, path) => path) };
}

export const requestRateDerived: DerivedMetricSpec = {
	id: 'request-rate',
	title: 'Request rate (req/s)',
	subtitle: 'Per-path req/s. Chip selects path; viewMode flips per-node lines / cluster aggregate.',
	tab: 'requests',
	sourceMetric: 'duration',
	recompute: recomputeRequestRate,
	// Points already sit on the render lattice, one per series, so the fold's
	// default 'mean' leaves them as they are. fillParent is forwarded so the
	// expand dialog fills the canvas.
	Renderer: ({ records, timeRange, nodes, viewMode, fillParent }) => (
		<PerPathRateRenderer
			records={records}
			timeRange={timeRange}
			nodes={nodes}
			viewMode={viewMode}
			yAxis={{ unit: '/s', formatter: 'count-si' }}
			compute={computeForRenderer}
			fillParent={fillParent}
		/>
	),
	primitive: 'line',
	yAxis: { unit: '/s', formatter: 'count-si' },
};
