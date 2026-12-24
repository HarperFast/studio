import type { Series, SeriesPoint } from '../types/analytics';

export interface SeriesLine {
	name: string;
	value: (point: SeriesPoint) => number | null;
	/** One of the band's two edges, rather than the line drawn through it. */
	edge: boolean;
}

const lowerEdge = (point: SeriesPoint) => point.band?.[0] ?? null;
const upperEdge = (point: SeriesPoint) => point.band?.[1] ?? null;
const lineValue = (point: SeriesPoint) => point.y;

/** The lines `series` stands for, lowest first: three when it has a band, otherwise its own. */
export function seriesLines(series: Series): SeriesLine[] {
	const { band, label } = series;
	if (!band) { return [{ name: label, value: lineValue, edge: false }]; }
	return [
		{ name: `${band.lower} · ${label}`, value: lowerEdge, edge: true },
		{ name: `${band.line} · ${label}`, value: lineValue, edge: false },
		{ name: `${band.upper} · ${label}`, value: upperEdge, edge: true },
	];
}
