// Shared chip-row + filtered LineChart pattern. Used by duration, success,
// transfer, response_200, db-{read,write,message}.
//
// Two ways to slice the data:
//   1. Pipeline runs once with `perNode: true` so series come back as
//      one-per-(dim, node). The chip selector still picks one DIMENSION
//      value (path/table/path·method) — filtering keeps every node line
//      for that dimension. Operator immediately sees which node is hot
//      for the selected path/table.
//   2. When spec.quantileSelector is set, the user can swap the underlying
//      percentile field (p50/p95/p99) via a small button group above the
//      chart. The pipeline re-runs with the chosen field substituted.
//      A spec with a `percentileBand` draws that band, and a key for it in
//      the picker's place, whenever only one line is left to draw.

import { useMemo, useState } from 'react';
import { NodeLegend } from '../charts/NodeLegend';
import { useNodeFilteredSeries } from '../hooks/useNodeFilteredSeries';
import { useRovingRadioGroup } from '../hooks/useRovingRadioGroup';
import { NODE_PALETTE } from '../lib/nodeColors';
import { runPercentileBand, withPercentile } from '../pipeline/percentileBand';
import { runPipeline } from '../pipeline/pipeline';
import type { AnalyticsDataPoint, MetricSpec, Series, SeriesData, TimeRange } from '../types/analytics';
import { DimensionChipRow } from './DimensionChipRow';
import { DimensionCombobox } from './DimensionCombobox';
import { LineChart } from './LineChart';
import { PercentileBandKey } from './PercentileBandKey';

const OTHER_KEY = 'Other';
const CHIP_LIMIT = 12;

interface Props {
	spec: MetricSpec;
	records: AnalyticsDataPoint[];
	timeRange: TimeRange;
	nodes: string[];
	ariaLabel?: string;
	/** 'per-node' (default) breaks each chip-selected dimension into one
	 *  line per node; 'aggregate' folds nodes into one cluster series per
	 *  dim. */
	viewMode?: 'per-node' | 'aggregate';
	/** When true, the chart inside this renderer fills its parent's
	 *  vertical space — used by the expand-to-fullscreen dialog. */
	fillParent?: boolean;
}

export function DimensionSelectorRenderer({
	spec,
	records,
	timeRange,
	nodes,
	ariaLabel = 'Dimension',
	viewMode = 'per-node',
	fillParent,
}: Props) {
	const perNode = viewMode === 'per-node';
	// ── Quantile selector state (when spec opts in) ─────────────────────
	const quantileFields = spec.quantileSelector?.fields;
	const [quantile, setQuantile] = useState<string>(
		spec.quantileSelector?.default ?? '',
	);
	const effectiveQuantile = quantileFields?.some((q) => q.field === quantile)
		? quantile
		: (spec.quantileSelector?.default ?? '');

	// Roving-tabindex radiogroup behavior for the quantile picker (single tab
	// stop, arrow keys move focus + selection).
	const quantileValues = useMemo(() => quantileFields?.map((q) => q.field) ?? [], [quantileFields]);
	const { getRadioProps: getQuantileRadioProps } = useRovingRadioGroup(
		quantileValues,
		effectiveQuantile,
		setQuantile,
	);

	// Build the runtime spec — substitute the chosen percentile field if a
	// quantile selector is active. groupBy specs only.
	const runtimeSpec = useMemo<MetricSpec>(() => {
		const chosen = quantileFields?.find((q) => q.field === effectiveQuantile);
		return chosen ? withPercentile(spec, chosen) : spec;
	}, [spec, quantileFields, effectiveQuantile]);

	const pipelineOptions = useMemo(
		() => ({ perNode, snapToPeriod: true, downsampleToWindow: true }),
		[perNode],
	);
	const fullData = useMemo<SeriesData>(
		() => runPipeline(runtimeSpec, records, timeRange, nodes, pipelineOptions),
		[runtimeSpec, records, timeRange, nodes, pipelineOptions],
	);

	// Build the dimension list (the chip-row values) from each series's
	// structured `dim` field, excluding the special OTHER aggregate.
	const dimValues = useMemo(() => {
		const seen = new Set<string>();
		for (const s of fullData.series) {
			const dim = s.dim ?? s.key;
			if (dim === OTHER_KEY) { continue; }
			seen.add(dim);
		}
		return [...seen];
	}, [fullData.series]);

	const hasOther = fullData.series.some((s) => (s.dim ?? s.key) === OTHER_KEY);
	const [selectedDim, setSelectedDim] = useState<string>(() => dimValues[0] ?? '');
	const effectiveDim = dimValues.includes(selectedDim) ? selectedDim : (dimValues[0] ?? '');

	// Keep only the selected dimension's series, then apply the shared
	// per-node relabel/color/legend-filter scaffolding — the per-Recharts
	// <Legend> is hidden so the chart area gets full vertical real estate.
	const dimFilteredData: SeriesData = useMemo(() => ({
		...fullData,
		series: fullData.series.filter((s) => (s.dim ?? s.key) === effectiveDim),
	}), [fullData, effectiveDim]);
	const { data: filteredData, isActive, handleLegendClick } = useNodeFilteredSeries(dimFilteredData, nodes);

	const onlyLine = filteredData.series.length === 1 ? filteredData.series[0] : undefined;
	const drawsBand = onlyLine !== undefined && spec.percentileBand !== undefined;
	const lineData = effectiveQuantile === spec.percentileBand?.line.field ? fullData : undefined;
	const bandData = useMemo<SeriesData | undefined>(
		() =>
			drawsBand
				? runPercentileBand(spec, records, timeRange, nodes, pipelineOptions, lineData)
				: undefined,
		[drawsBand, spec, records, timeRange, nodes, pipelineOptions, lineData],
	);
	const banded = useMemo<Series | undefined>(() => {
		if (!onlyLine || !bandData) { return undefined; }
		// The band's own percentile must leave one line too. Hiding the picker
		// because the one picked is sparse would leave no way back from it.
		const [match, ...others] = bandData.series.filter((s) =>
			(s.dim ?? s.key) === effectiveDim && (s.node === undefined || isActive(s.node))
		);
		if (others.length || match?.key !== onlyLine.key || !match.band) { return undefined; }
		return { ...onlyLine, points: match.points, band: match.band };
	}, [onlyLine, bandData, effectiveDim, isActive]);
	const chartData = useMemo<SeriesData>(
		() => (banded ? { ...filteredData, series: [banded] } : filteredData),
		[filteredData, banded],
	);

	return (
		<div className="flex h-full flex-col">
			{
				/* Selectors live above the chart (consistent with TrafficByTypeRenderer):
			    quantile (when the spec exposes one) on top, then the dimension
			    selector (chip row when ≤ CHIP_LIMIT values, combobox above it).
			    The chart fills the remaining space below; the per-node legend
			    stays at the bottom because it's a color key, not a selector. */
			}
			{banded?.band && <PercentileBandKey band={banded.band} color={banded.color ?? NODE_PALETTE[0]} />}
			{!banded && spec.quantileSelector && quantileFields && quantileFields.length > 1 && (
				<div
					role="radiogroup"
					aria-label="Quantile"
					className="flex flex-wrap justify-center gap-x-3 gap-y-1 pt-2 text-[11px]"
				>
					{quantileFields.map((q, idx) => {
						const active = q.field === effectiveQuantile;
						return (
							<button
								key={q.field}
								type="button"
								{...getQuantileRadioProps(idx)}
								data-testid="quantile-button"
								data-value={q.field}
								className="inline-flex items-center cursor-pointer border-none bg-transparent p-0 text-(--color-text-secondary)"
								style={{ opacity: active ? 1 : 0.3 }}
							>
								{q.label}
							</button>
						);
					})}
				</div>
			)}
			{dimValues.length > CHIP_LIMIT
				? (
					<DimensionCombobox
						dimensionValues={dimValues}
						selected={effectiveDim}
						onSelect={setSelectedDim}
						otherKey={hasOther ? OTHER_KEY : undefined}
						ariaLabel={ariaLabel}
					/>
				)
				: (
					<DimensionChipRow
						dimensionValues={dimValues}
						selected={effectiveDim}
						onSelect={setSelectedDim}
						otherKey={hasOther ? OTHER_KEY : undefined}
						ariaLabel={ariaLabel}
					/>
				)}
			<div className="min-h-0 flex-1" style={{ marginTop: 8 }}>
				<LineChart
					data={chartData}
					yAxis={spec.yAxis}
					xDomain={[timeRange.startTime, timeRange.endTime]}
					fillParent={fillParent}
					hideLegend={perNode}
				/>
			</div>
			{perNode && nodes.length > 0 && (
				<NodeLegend
					nodeIds={nodes}
					isActive={isActive}
					onClickNode={handleLegendClick}
				/>
			)}
		</div>
	);
}
