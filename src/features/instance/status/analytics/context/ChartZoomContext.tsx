import { createContext, type ReactNode, useContext } from 'react';
import type { CustomRange } from './timePresets';

type ZoomTo = (range: CustomRange) => void;

const ChartZoomContext = createContext<ZoomTo | null>(null);

export function ChartZoomProvider({ zoomTo, children }: { zoomTo: ZoomTo; children: ReactNode }) {
	return <ChartZoomContext.Provider value={zoomTo}>{children}</ChartZoomContext.Provider>;
}

/** Null where there is no time range to narrow: a component's page draws these charts outside Status. */
export function useChartZoom(): ZoomTo | null {
	return useContext(ChartZoomContext);
}

/** For a chart in a dialog, which would cover the page's new range and the way back to the old one. */
export function CloseOnChartZoom({ close, children }: { close: () => void; children: ReactNode }) {
	const zoomTo = useChartZoom();
	const closeAndZoom = zoomTo && ((range: CustomRange) => {
		close();
		zoomTo(range);
	});
	return <ChartZoomContext.Provider value={closeAndZoom}>{children}</ChartZoomContext.Provider>;
}
