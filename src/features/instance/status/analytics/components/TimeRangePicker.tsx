import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger } from '@/components/ui/select';
import { cn } from '@/lib/cn';
import { RefreshCw, Undo2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { CUSTOM_RANGE } from '../../statusSearch';
import { useAnalyticsContext } from '../context/AnalyticsContext';
import {
	customBucketChoices,
	type CustomRange,
	formatBucketLabel,
	getPreset,
	REFRESH_OPTIONS,
	TIME_PRESETS,
	type TimePresetId,
} from '../context/timePresets';
import { formatRelativeUpdate, useAnalyticsFreshness } from '../hooks/useAnalyticsFreshness';
import { formatTimeRange, formatTooltipTime } from '../lib/time';
import { CustomRangeDialog } from './CustomRangeDialog';

/** Not `CUSTOM_RANGE`: Radix reports only a changed value, and this has to open the dialog again
 *  while a custom range is already picked. */
const PICK_CUSTOM_RANGE = 'pick-custom';

function TwoLineLabel({ value, caption }: { value: string; caption: string }) {
	return (
		<span className="flex flex-col items-start leading-tight">
			<span>{value}</span>
			<span className="text-[11px] font-normal text-muted-foreground">{caption}</span>
		</span>
	);
}

function pointCount(durationMs: number, bucketMs: number): string {
	const points = Math.round(durationMs / bucketMs);
	return `${points.toLocaleString()} point${points === 1 ? '' : 's'}`;
}

interface Props {
	/** The preset in use, or the one to go back to while `customRange` is. */
	presetId: TimePresetId;
	onPresetChange: (id: TimePresetId) => void;
	customRange?: CustomRange | null;
	onCustomRangeChange: (range: CustomRange) => void;
	/** The bucket the charts are drawn at, one of the range's `resolutions`. */
	bucketMs: number;
	onBucketChange: (ms: number) => void;
	refreshMs: number;
	onRefreshChange: (ms: number) => void;
	onManualRefresh: () => void;
}

export function TimeRangePicker({
	presetId,
	onPresetChange,
	customRange,
	onCustomRangeChange,
	bucketMs,
	onBucketChange,
	refreshMs,
	onRefreshChange,
	onManualRefresh,
}: Props) {
	const { instanceParams, timeRange } = useAnalyticsContext();
	const { isFetching, lastFetchedAt, now } = useAnalyticsFreshness(instanceParams.entityId);
	const updatedLabel = formatRelativeUpdate(lastFetchedAt, now);
	const preset = getPreset(presetId);
	const bucketChoices = customRange ? customBucketChoices(customRange) : preset;
	const rangeLabel = customRange ? formatTimeRange(customRange.startTime, customRange.endTime) : preset.label;
	const [isPickingRange, setIsPickingRange] = useState(false);
	const rangeTriggerRef = useRef<HTMLButtonElement>(null);

	return (
		// gap-3 between groups, 0 inside the refresh group — the spacing is what
		// tells you the interval belongs to the refresh action rather than to the
		// range picker beside it.
		<div className="flex flex-wrap items-center justify-end gap-3">
			{updatedLabel && (
				<span
					className="text-xs text-muted-foreground tabular-nums"
					// No aria-live: a self-ticking timestamp causes screen
					// readers to re-announce every interval. Full ISO time
					// is exposed via title for hover.
					title={lastFetchedAt ? new Date(lastFetchedAt).toLocaleString() : undefined}
					aria-label={lastFetchedAt ? `Last updated ${new Date(lastFetchedAt).toLocaleString()}` : undefined}
				>
					Updated {updatedLabel}
				</span>
			)}
			{customRange && (
				<Button type="button" variant="ghost" size="sm" onClick={() => onPresetChange(presetId)}>
					<Undo2 /> Back to {preset.label.toLowerCase()}
				</Button>
			)}
			<Select
				value={customRange ? CUSTOM_RANGE : presetId}
				onValueChange={(v) => v === PICK_CUSTOM_RANGE ? setIsPickingRange(true) : onPresetChange(v as TimePresetId)}
			>
				{
					/* Labels rendered straight into the triggers, not reflected by
				    Radix from the selected item, so the two-line stack holds in any
				    Radix version. h-auto stops the default h-9 clipping the second line. */
				}
				<SelectTrigger
					ref={rangeTriggerRef}
					aria-label="Time range"
					title={customRange
						? `${formatTooltipTime(customRange.startTime)} – ${formatTooltipTime(customRange.endTime)}`
						: 'Time range'}
					className="h-auto min-h-9 min-w-[140px] py-1"
				>
					<TwoLineLabel value={rangeLabel} caption={customRange ? 'custom range' : 'range'} />
				</SelectTrigger>
				{/* Left alone, the Enter that picks "Custom…" goes on to submit the dialog it opened. */}
				<SelectContent onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}>
					{TIME_PRESETS.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}
					<SelectSeparator />
					{customRange && <SelectItem value={CUSTOM_RANGE}>{rangeLabel}</SelectItem>}
					<SelectItem value={PICK_CUSTOM_RANGE}>Custom…</SelectItem>
				</SelectContent>
			</Select>
			<CustomRangeDialog
				open={isPickingRange}
				onOpenChange={setIsPickingRange}
				initialRange={customRange ?? timeRange}
				onApply={onCustomRangeChange}
				returnFocusRef={rangeTriggerRef}
			/>
			{
				/* A finer resolution is a bigger, slower response from Harper
			    5.5+, which folds its rows to it, hence the point counts. */
			}
			<Select value={String(bucketMs)} onValueChange={(v) => onBucketChange(Number(v))}>
				<SelectTrigger aria-label="Resolution" title="Resolution" className="h-auto min-h-9 w-[128px] py-1">
					<TwoLineLabel value={formatBucketLabel(bucketMs)} caption="per point" />
				</SelectTrigger>
				<SelectContent>
					{bucketChoices.resolutions.map((ms) => (
						<SelectItem key={ms} value={String(ms)}>
							<TwoLineLabel value={formatBucketLabel(ms)} caption={pointCount(bucketChoices.durationMs, ms)} />
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{
				/* Auto-refresh interval + refresh-now, joined into one control. Sat as
			    a bare Select next to the range picker before, at the same gap and
			    the same weight, so "60s" read as a second time setting — a chart
			    granularity — rather than "re-fetch every 60s". Attaching it to the
			    refresh icon is what disambiguates it; the shared border/background
			    lives on this wrapper and the children opt out of their own. */
			}
			<div
				role="group"
				aria-label="Auto-refresh"
				title={customRange ? 'A custom range stays where it is, so auto-refresh is off' : undefined}
				className="flex items-stretch rounded-md border border-input bg-white shadow-xs dark:bg-grey-700"
			>
				<Select
					value={String(refreshMs)}
					onValueChange={(v) => onRefreshChange(Number(v))}
					disabled={!!customRange}
				>
					{
						/* Two-line to match the range picker: the interval on top, a
					    muted "reload" beneath, so the collapsed value reads as a
					    reload cadence rather than another time setting. The dropdown
					    options stay single-line — "reload" on each would be noise,
					    since (unlike the range picker's per-option bucket) it's the
					    same word every time. */
					}
					<SelectTrigger
						aria-label="Auto-refresh interval"
						title={customRange ? undefined : 'Auto-refresh interval'}
						className="h-auto min-h-9 w-[96px] rounded-r-none border-0 bg-transparent py-1 shadow-none dark:bg-transparent"
					>
						{
							/* Rendered directly, same as the range trigger — driven by
						    `refreshMs`, not Radix's selected-item reflection. */
						}
						<span className="flex flex-col items-start leading-tight">
							<span>
								{REFRESH_OPTIONS.find((o) => o.value === refreshMs)?.label ?? `${Math.round(refreshMs / 1000)}s`}
							</span>
							<span className="text-[11px] font-normal text-muted-foreground">reload</span>
						</span>
					</SelectTrigger>
					<SelectContent>
						{REFRESH_OPTIONS.map((o) => <SelectItem key={o.value} value={String(o.value)}>{o.label}</SelectItem>)}
					</SelectContent>
				</Select>
				<span aria-hidden="true" className="my-1.5 w-px shrink-0 bg-border" />
				<Button
					variant="ghost"
					size="icon"
					onClick={onManualRefresh}
					disabled={isFetching}
					aria-busy={isFetching}
					aria-label={isFetching ? 'Refreshing…' : 'Refresh now'}
					title={isFetching ? 'Refreshing…' : 'Refresh now'}
					// h-auto (overriding size-9's height) so the button fills the
					// group's now two-line height; width stays square-ish.
					className="h-auto w-9 rounded-l-none"
				>
					<RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
				</Button>
			</div>
		</div>
	);
}
