import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useMemo, useState } from 'react';
import { TableSizeSnapshot } from '../charts/TableSizeSnapshot';
import { TableSizeTrend } from '../charts/TableSizeTrend';
import { useAnalyticsContext } from '../context/AnalyticsContext';
import { useAnalyticsRecords } from '../hooks/useAnalyticsRecords';
import { useNewestRows } from '../hooks/useNewestRows';
import { buildDerived, type RankBy, type TableSizeDerived } from '../lib/tableSize';
import type { AnalyticsDataPoint, TableSizeRecord } from '../types/analytics';
import { MetricPanel } from './MetricPanel';
import { PanelErrorBoundary } from './PanelErrorBoundary';
import { PanelCard, PanelStateOrChart } from './PanelShell';

// Some Harper builds emit the bucket timestamp as `id`, others as `time`.
// Accept either, but synthesize `id` from `time` so downstream
// (buildDerived → tableSize.normalizeRecords) gets the contract it
// expects. Drop rows that have neither — they'd feed NaN timestamps and
// silently produce wrong snapshots.
function toTableSizeRecords(data: readonly AnalyticsDataPoint[]): TableSizeRecord[] {
	const rows = data as unknown as Array<TableSizeRecord & { time?: number }>;
	const cleaned: TableSizeRecord[] = [];
	let withoutTimestamp = 0;
	for (const r of rows) {
		if (typeof r.id === 'number') {
			cleaned.push(r);
		} else if (typeof r.time === 'number') {
			cleaned.push({ ...r, id: r.time });
		} else {
			withoutTimestamp++;
		}
	}
	if (withoutTimestamp > 0) {
		console.warn('[table-size] dropped rows missing both id and time', {
			dropped: withoutTimestamp,
			total: rows.length,
		});
	}
	return cleaned;
}

function derivedClusterNodes(derived: TableSizeDerived): string[] {
	return derived.snapshot.byNode.map((b) => b.node);
}

export function StorageTab() {
	return (
		<div className="grid grid-cols-1 gap-4">
			<PanelErrorBoundary metric="table-size">
				<TableSizePanels />
			</PanelErrorBoundary>
			<div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
				<MetricPanel metric="database-size" />
				<MetricPanel metric="transaction-log-growth" />
				<MetricPanel metric="storage-volume" />
			</div>
		</div>
	);
}

function TableSizePanels() {
	const { timeRange, bucketMs, instanceParams } = useAnalyticsContext();
	const { data, isLoading, isError, error, isPlaceholderData, isSuccess, refetch } = useAnalyticsRecords({
		metric: 'table-size',
		startTime: timeRange.startTime,
		endTime: timeRange.endTime,
		instanceParams,
		bucketMs,
	});

	const raw = useMemo(() => toTableSizeRecords(data ?? []), [data]);
	// The snapshot shows each table's size now, which a bucket Harper averaged
	// would understate for a growing table: read it from the newest raw rows.
	const newest = useNewestRows({
		metric: 'table-size',
		window: timeRange,
		bucketMs,
		instanceParams,
		windowRows: data,
		windowRowsSettled: isSuccess && !isPlaceholderData,
		windowRowsFailed: isError,
	});
	const newestRaw = useMemo(() => (newest.rows ? toTableSizeRecords(newest.rows) : undefined), [newest.rows]);
	// bucketMs aligns the trend's bucket grid with the metric panels' so the
	// value-synced crosshair matches across the tab (see computeBucketMs).
	const derived = useMemo(
		() => buildDerived(raw, timeRange, bucketMs, newestRaw),
		[raw, timeRange.startTime, timeRange.endTime, bucketMs, newestRaw],
	);

	// Backs TableSizeTrend's rank toggle — the trend chart renders bytes/%
	// buttons and reports clicks via onRankChange (previously wired to a
	// no-op, leaving dead toggle UI).
	const [rankBy, setRankBy] = useState<RankBy>('bytes');
	const [selected, setSelected] = useState<string | null>(null);
	const effectiveSelection = useMemo(() => {
		if (selected && derived.snapshot.tableSet.includes(selected)) { return selected; }
		return derived.defaultSelection(rankBy);
	}, [selected, derived, rankBy]);

	const loading = isLoading || newest.isLoading;
	const upstreamEmpty = derived.emptyCause === 'upstream-empty';
	if (loading || isError || upstreamEmpty) {
		// One card until there are tables to show: the snapshot and trend cards
		// read the same fetch, so each would repeat the same state.
		return (
			<Card>
				<CardHeader>
					<CardTitle>Table sizes</CardTitle>
					<CardDescription>Per-table storage breakdown.</CardDescription>
				</CardHeader>
				<CardContent>
					<PanelStateOrChart
						isLoading={loading}
						isError={isError}
						error={error}
						isEmpty={upstreamEmpty}
						emptyMessage="No table-size data in the selected window."
						onRetry={refetch}
					>
						{null}
					</PanelStateOrChart>
				</CardContent>
			</Card>
		);
	}

	// renderSnapshot/renderTrend accept the opts shape ChartExpandButton passes,
	// but TableSizeSnapshot/Trend don't yet support fillParent *sizing* — they
	// render at their native size in both inline and dialog views. Wiring that
	// in is a follow-up. The trend does consume the flag to move the dialog
	// instance into the dialog's own crosshair-sync scope.
	const renderSnapshot = (_opts?: { fillParent: boolean }) => (
		<TableSizeSnapshot
			snapshot={derived.snapshot}
			viewMode="per-node"
			selectedTable={effectiveSelection}
			onChipSelect={setSelected}
			onBarClick={setSelected}
			allOtherHint={derived.emptyCause === 'all-other'}
		/>
	);
	const renderTrend = (opts?: { fillParent: boolean }) => (
		effectiveSelection
			? (
				<TableSizeTrend
					derived={derived}
					viewMode="per-node"
					selectedTable={effectiveSelection}
					onChipSelect={setSelected}
					manualSelection={selected !== null}
					range={timeRange}
					clusterNodeIds={derivedClusterNodes(derived)}
					rankBy={rankBy}
					onRankChange={setRankBy}
					// fillParent here means "rendered in the expand dialog" — the
					// trend doesn't implement fillParent sizing yet; it only uses
					// the flag to scope crosshair sync to the dialog.
					fillParent={opts?.fillParent ?? false}
				/>
			)
			: (
				<div className="h-64 rounded-md border border-border bg-muted/20 p-4 text-sm text-muted-foreground flex items-center justify-center">
					No table selected.
				</div>
			)
	);

	// Unlike MetricPanel, canExport ignores placeholder rows: hiding the actions
	// unmounts ChartExpandButton, which would close an open dialog at every
	// window slide.
	return (
		<div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
			<PanelCard
				title="Table size — snapshot"
				description="Bytes per table, per node. Click a segment to pin the trend below."
				expandDescription="Bytes per table, per node."
				exportSlug="table-size-snapshot"
				canExport
				renderChart={renderSnapshot}
			>
				{renderSnapshot()}
			</PanelCard>
			<PanelCard
				title="Table size — trend"
				description={effectiveSelection
					? `Growth of ${effectiveSelection} over the selected window.`
					: 'Pick a table to see its trend.'}
				exportSlug="table-size-trend"
				canExport={Boolean(effectiveSelection)}
				renderChart={renderTrend}
			>
				{renderTrend()}
			</PanelCard>
		</div>
	);
}
