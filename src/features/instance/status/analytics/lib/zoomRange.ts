import { type CustomRange, isCustomRange } from '../context/timePresets';

const MINUTE = 60_000;

/** Harper records one row a minute by default (analytics.aggregatePeriod), so a shorter range would be a
 *  handful of points. */
export const MIN_ZOOM_MS = 5 * MINUTE;

/**
 * The time range for a drag between two moments, in either direction, on a chart drawn over `domain`.
 * It holds everything dragged over and ends on whole minutes, which is what the custom range form edits.
 */
export function zoomRange(from: number, to: number, domain: readonly [number, number]): CustomRange | null {
	const earliest = Math.ceil(domain[0] / MINUTE) * MINUTE;
	const latest = Math.floor(domain[1] / MINUTE) * MINUTE;
	const start = Math.floor(Math.min(from, to) / MINUTE) * MINUTE;
	const end = Math.ceil(Math.max(from, to) / MINUTE) * MINUTE;
	const endTime = Math.min(latest, Math.max(end, start + MIN_ZOOM_MS));
	const startTime = Math.max(earliest, Math.min(start, endTime - MIN_ZOOM_MS));
	return isCustomRange(startTime, endTime) ? { startTime, endTime } : null;
}
