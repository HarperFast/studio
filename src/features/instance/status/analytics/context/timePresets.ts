// Bucket-by-window clamps. Per the SRE review: a 30d window with 1m buckets
// across N nodes and 50 tables is on the order of 11M rows and OOMs the tab.
// Each preset declares its default bucket and the bucket sizes it offers.

import type { TimeRange } from '../types/analytics';

/** The bucket sizes a window of one length can be drawn at. */
export interface BucketChoices {
	durationMs: number;
	/** Default bucket, sized so a panel chart lands in `PANEL_POINT_TARGET`.
	 *  One of `resolutions`. */
	bucketMs: number;
	/** Bucket sizes the operator can pick for this range, finest first: every
	 *  `BUCKET_SIZES` entry that draws between `RESOLUTION_POINT_LIMITS.min`
	 *  and `.max` points. The pick is sent to Harper as `bucket_ms` and is
	 *  the lattice the charts draw on. */
	resolutions: readonly number[];
}

export interface TimePreset extends BucketChoices {
	id: TimePresetId;
	label: string;
}

/** A window with a start and an end of its own, where a preset's always ends now. */
export interface CustomRange {
	startTime: number;
	endTime: number;
}

export type TimePresetId = '1h' | '6h' | '24h' | '7d' | '30d';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Bucket sizes a range can be drawn at. Each is a whole number of Harper's
 *  60 s aggregate period (there is no finer data) and divides a day, so
 *  Harper's epoch-aligned buckets fall on the same boundaries at every size. */
export const BUCKET_SIZES: readonly number[] = [
	MIN,
	2 * MIN,
	5 * MIN,
	10 * MIN,
	15 * MIN,
	30 * MIN,
	HOUR,
	2 * HOUR,
	4 * HOUR,
	6 * HOUR,
	12 * HOUR,
	DAY,
];

/** Fewest and most points a resolution choice may draw per series. Below the
 *  minimum a chart is a handful of dots. 720 is what the 30 d range drew in the
 *  expanded dialog before the choice existed; past it the response grows with
 *  little to show for it. A metric with many series can still pass
 *  `getAnalytics`' `MAX_ROWS` below it, and is then fetched coarser. */
export const RESOLUTION_POINT_LIMITS = { min: 24, max: 720 } as const;

function resolutionsFor(durationMs: number): number[] {
	return BUCKET_SIZES.filter((size) => {
		const points = durationMs / size;
		return points >= RESOLUTION_POINT_LIMITS.min && points <= RESOLUTION_POINT_LIMITS.max;
	});
}

function preset(id: TimePresetId, label: string, durationMs: number, bucketMs: number): TimePreset {
	return { id, label, durationMs, bucketMs, resolutions: resolutionsFor(durationMs) };
}

/** Points a panel-sized chart aims for. Above this the line is denser than the
 *  panel has pixels, so the extra samples cost payload and render time and buy
 *  nothing; the 1h preset undershoots because Harper's own aggregate period is
 *  60 s and there is no finer data to ask for. */
export const PANEL_POINT_TARGET = { min: 100, max: 200 } as const;

export const TIME_PRESETS: readonly TimePreset[] = [
	// The default bucket lands `durationMs / bucketMs` inside PANEL_POINT_TARGET.
	//                                                    default  resolutions
	preset('1h', 'Last 1 hour', HOUR, 1 * MIN), //     60 points  1m, 2m
	preset('6h', 'Last 6 hours', 6 * HOUR, 2 * MIN), //  180        1m … 15m
	preset('24h', 'Last 24 hours', DAY, 10 * MIN), //    144        2m … 1h
	preset('7d', 'Last 7 days', 7 * DAY, HOUR), //       168        15m … 6h
	preset('30d', 'Last 30 days', 30 * DAY, 4 * HOUR), // 180        1h … 1d
];

export const DEFAULT_PRESET_ID: TimePresetId = '1h';

export function getPreset(id: TimePresetId): TimePreset {
	const p = TIME_PRESETS.find((x) => x.id === id);
	if (!p) { throw new Error(`Unknown preset: ${id}`); }
	return p;
}

/** Widest custom range: the widest preset, so no custom range asks Harper for more than a preset can. */
export const MAX_CUSTOM_RANGE_MS = TIME_PRESETS[TIME_PRESETS.length - 1].durationMs;

const LAST_DATE_MS = 8.64e15;

/** Whether `startTime` and `endTime` make a range the charts can draw. Harper refuses a
 *  `start_time` of 0 or less (harper `validation/analyticsValidator.ts`), and formatting a time past
 *  the last date JavaScript has throws. */
export function isCustomRange(startTime: number, endTime: number): boolean {
	return Number.isInteger(startTime) && Number.isInteger(endTime)
		&& startTime > 0 && startTime < endTime && endTime <= LAST_DATE_MS
		&& endTime - startTime <= MAX_CUSTOM_RANGE_MS;
}

/** The choices for a custom range, by the rule the presets follow. Under 24 minutes no size reaches
 *  `RESOLUTION_POINT_LIMITS.min`, which leaves the finest. */
export function customBucketChoices({ startTime, endTime }: CustomRange): BucketChoices {
	const durationMs = endTime - startTime;
	const resolutions = resolutionsFor(durationMs);
	return {
		durationMs,
		bucketMs: targetBucketMs(durationMs),
		resolutions: resolutions.length > 0 ? resolutions : [BUCKET_SIZES[0]],
	};
}

export function resolveBucketMs(choices: BucketChoices, bucketMs: number | undefined): number {
	return bucketMs !== undefined && choices.resolutions.includes(bucketMs) ? bucketMs : choices.bucketMs;
}

/** Human phrase for a bucket duration — "1 minute", "10 minutes", "4 hours",
 *  "1 day". Labels the resolution picker. Every `BUCKET_SIZES` entry is a
 *  whole number of minutes, hours or days; the seconds / raw-ms branches are
 *  just defensive for a future odd value. */
export function formatBucketLabel(bucketMs: number): string {
	const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
	if (bucketMs >= DAY && bucketMs % DAY === 0) { return plural(bucketMs / DAY, 'day'); }
	if (bucketMs >= HOUR && bucketMs % HOUR === 0) { return plural(bucketMs / HOUR, 'hour'); }
	if (bucketMs >= MIN && bucketMs % MIN === 0) { return plural(bucketMs / MIN, 'minute'); }
	if (bucketMs >= 1000 && bucketMs % 1000 === 0) { return plural(bucketMs / 1000, 'second'); }
	return `${bucketMs} ms`;
}

/**
 * Default bucket for a window of `windowMs`: the finest size that stays within
 * `PANEL_POINT_TARGET.max` points, which is each preset's own default. A custom
 * range starts at it, and `renderBucketMs` falls back to it for a window that
 * carries no bucket of its own.
 *
 * Builds that ignore `bucket_ms` (Harper before 5.5, harper-pro 5.1.22)
 * return rows at raw emission cadence, and without a fold onto this lattice
 * the pipeline draws them at `spec.bucket.fallbackMs` — 60 s regardless of
 * the selected window. A 30 d window rendered 43 200 points instead of 720
 * (#1576 follow-up).
 *
 * A preset-sized window MUST resolve to exactly that preset's default, or
 * StorageTab's trend grid (aligned to the context's `bucketMs`, #1514) and the
 * panels' lattice diverge and crosshair sync breaks; timePresets.test locks it.
 */
export function targetBucketMs(windowMs: number): number {
	if (!Number.isFinite(windowMs) || windowMs <= 0) { return BUCKET_SIZES[0]; }
	const widest = TIME_PRESETS[TIME_PRESETS.length - 1];
	// 1% slack: a live `endTime = Date.now()` bound makes the computed
	// window drift a few ms off the preset's exact duration.
	const size = windowMs <= widest.durationMs * 1.01
		? BUCKET_SIZES.find((ms) => windowMs / ms <= PANEL_POINT_TARGET.max)
		: undefined;
	// Past the widest preset, hold its points-per-window ratio rather than
	// falling back to the finest bucket and re-creating the density problem.
	return size ?? Math.ceil(windowMs / (widest.durationMs / widest.bucketMs));
}

export function renderBucketMs(window: TimeRange): number {
	const own = window.bucketMs;
	if (typeof own === 'number' && Number.isFinite(own) && own > 0) { return own; }
	return targetBucketMs(window.endTime - window.startTime);
}

export interface RefreshOption {
	label: string;
	value: number;
}

export const REFRESH_OPTIONS: readonly RefreshOption[] = [
	{ label: 'Off', value: 0 },
	{ label: '30s', value: 30_000 },
	{ label: '60s', value: 60_000 },
	{ label: '5m', value: 300_000 },
];

export const DEFAULT_REFRESH_MS = 60_000;
