import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { cn } from '@/lib/cn';
import { RefreshCw } from 'lucide-react';
import { useAnalyticsContext } from '../context/AnalyticsContext';
import { formatBucketLabel, getPreset, REFRESH_OPTIONS, TIME_PRESETS, type TimePresetId } from '../context/timePresets';
import { formatRelativeUpdate, useAnalyticsFreshness } from '../hooks/useAnalyticsFreshness';

/** A control's value on top and a muted word beneath that says what the value
 *  is, so three side-by-side dropdowns each read as their own setting. */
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
	presetId: TimePresetId;
	onPresetChange: (id: TimePresetId) => void;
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
	bucketMs,
	onBucketChange,
	refreshMs,
	onRefreshChange,
	onManualRefresh,
}: Props) {
	const { instanceParams } = useAnalyticsContext();
	const { isFetching, lastFetchedAt, now } = useAnalyticsFreshness(instanceParams.entityId);
	const updatedLabel = formatRelativeUpdate(lastFetchedAt, now);
	const preset = getPreset(presetId);

	return (
		// gap-3 between groups, 0 inside the refresh group — the spacing is what
		// tells you the interval belongs to the refresh action rather than to the
		// range picker beside it.
		<div className="flex items-center gap-3">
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
			<Select value={presetId} onValueChange={(v) => onPresetChange(v as TimePresetId)}>
				{
					/* Labels rendered straight into the triggers — the collapsed
				    value is driven by props here, not by Radix reflecting the
				    selected item, so the two-line stack is guaranteed regardless of
				    how a given Radix version treats <SelectValue> children. h-auto
				    keeps both lines from being clipped by the default h-9. */
				}
				<SelectTrigger aria-label="Time range" title="Time range" className="h-auto min-h-9 w-[140px] py-1">
					<TwoLineLabel value={preset.label} caption="range" />
				</SelectTrigger>
				<SelectContent>
					{TIME_PRESETS.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}
				</SelectContent>
			</Select>
			{
				/* Resolution: the bucket each chart point covers. Harper 5.5+
			    folds its stored rows to this size (`bucket_ms`), so a finer
			    choice is a bigger, slower response; each option shows the
			    points it draws so that cost is visible before choosing. */
			}
			<Select value={String(bucketMs)} onValueChange={(v) => onBucketChange(Number(v))}>
				<SelectTrigger aria-label="Resolution" title="Resolution" className="h-auto min-h-9 w-[128px] py-1">
					<TwoLineLabel value={formatBucketLabel(bucketMs)} caption="per point" />
				</SelectTrigger>
				<SelectContent>
					{preset.resolutions.map((ms) => (
						<SelectItem key={ms} value={String(ms)}>
							<TwoLineLabel value={formatBucketLabel(ms)} caption={pointCount(preset.durationMs, ms)} />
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
				className="flex items-stretch rounded-md border border-input bg-white shadow-xs dark:bg-grey-700"
			>
				<Select value={String(refreshMs)} onValueChange={(v) => onRefreshChange(Number(v))}>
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
						title="Auto-refresh interval"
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
