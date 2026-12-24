import type { Series, SeriesPoint } from '../types/analytics';

export const BAND_FILL_OPACITY = 0.2;

interface SeriesLine {
	name: string;
	value: (point: SeriesPoint) => number | null;
	/** One of the band's two edges, rather than the line drawn through it. */
	edge: boolean;
}

const lowerEdge = (point: SeriesPoint) => point.band?.[0] ?? null;
const upperEdge = (point: SeriesPoint) => point.band?.[1] ?? null;
const lineValue = (point: SeriesPoint) => point.y;

/** Lowest first, which is the order the tooltip and the CSV list them in. */
export function seriesLines({ band, label }: Series): SeriesLine[] {
	if (!band) { return [{ name: label, value: lineValue, edge: false }]; }
	return [
		{ name: `${band.lower} · ${label}`, value: lowerEdge, edge: true },
		{ name: `${band.line} · ${label}`, value: lineValue, edge: false },
		{ name: `${band.upper} · ${label}`, value: upperEdge, edge: true },
	];
}
