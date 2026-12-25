import { type PointerEvent, useEffect, useState } from 'react';
import {
	DefaultZIndexes,
	getRelativeCoordinate,
	usePlotArea,
	useXAxisDomain,
	useXAxisInverseScale,
	useXAxisScale,
	ZIndexLayer,
} from 'recharts';
import { useChartZoom } from '../context/ChartZoomContext';
import type { CustomRange } from '../context/timePresets';
import { zoomRange } from '../lib/zoomRange';

const MIN_DRAG_PX = 5;

interface Drag {
	pointerId: number;
	fromPx: number;
	toPx: number;
	/** Where it began as a time, so that a refresh moving the chart mid-drag does not move the start. */
	from: number;
}

/**
 * Goes inside a Recharts chart whose x-axis is time. Touch is left to scroll the page; there, and on the
 * keyboard, the range menu's "Custom…" does the same.
 */
export function DragToZoom() {
	const zoomTo = useChartZoom();
	return zoomTo && <DragSurface zoomTo={zoomTo} />;
}

function DragSurface({ zoomTo }: { zoomTo: (range: CustomRange) => void }) {
	const plot = usePlotArea();
	const toPx = useXAxisScale();
	const toTime = useXAxisInverseScale();
	const domain = useXAxisDomain();
	const [drag, setDrag] = useState<Drag | null>(null);

	const isDragging = drag !== null;
	useEffect(() => {
		if (!isDragging) { return; }
		// Ahead of the dialog an expanded chart is in, which would close on the same key.
		const cancelOnEscape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') { return; }
			event.stopPropagation();
			setDrag(null);
		};
		window.addEventListener('keydown', cancelOnEscape, true);
		return () => window.removeEventListener('keydown', cancelOnEscape, true);
	}, [isDragging]);

	if (!plot || !toPx || !toTime || !domain) { return null; }

	const pointerPx = (event: PointerEvent<SVGRectElement>) =>
		plot.x + Math.min(plot.width, Math.max(0, getRelativeCoordinate(event).relativeX));
	const startPx = ({ from }: Drag) => Math.max(plot.x, Number(toPx(from)));
	// A refresh can move the chart under the pointer, so a drag has to be clear of where it was pressed, or
	// a still click would zoom, and of where its start is drawn now, or it would zoom to nothing marked.
	const isSelecting = (current: Drag, px: number) =>
		Math.min(Math.abs(px - current.fromPx), Math.abs(px - startPx(current))) >= MIN_DRAG_PX;

	const onPointerDown = (event: PointerEvent<SVGRectElement>) => {
		// Ctrl-click opens the context menu on a Mac, and no pointerup follows.
		if (event.pointerType === 'touch' || event.button !== 0 || event.ctrlKey) { return; }
		event.currentTarget.setPointerCapture(event.pointerId);
		const px = pointerPx(event);
		setDrag({ pointerId: event.pointerId, fromPx: px, toPx: px, from: Number(toTime(px)) });
	};
	const onPointerMove = (event: PointerEvent<SVGRectElement>) => {
		if (drag?.pointerId !== event.pointerId) { return; }
		const px = pointerPx(event);
		if (px !== drag.toPx) { setDrag({ ...drag, toPx: px }); }
	};
	const onPointerUp = (event: PointerEvent<SVGRectElement>) => {
		if (drag?.pointerId !== event.pointerId) { return; }
		setDrag(null);
		const px = pointerPx(event);
		if (!isSelecting(drag, px)) { return; }
		const range = zoomRange(drag.from, Number(toTime(px)), [Number(domain[0]), Number(domain[1])]);
		if (range) { zoomTo(range); }
	};

	return (
		<ZIndexLayer zIndex={DefaultZIndexes.label + 1}>
			<rect
				x={plot.x}
				y={plot.y}
				width={plot.width}
				height={plot.height}
				fill="transparent"
				className="cursor-crosshair select-none"
				data-testid="chart-zoom-surface"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onLostPointerCapture={(event) => event.pointerId === drag?.pointerId && setDrag(null)}
			/>
			{drag && isSelecting(drag, drag.toPx) && (
				<rect
					x={Math.min(startPx(drag), drag.toPx)}
					y={plot.y}
					width={Math.abs(drag.toPx - startPx(drag))}
					height={plot.height}
					className="pointer-events-none fill-primary/20 stroke-primary"
					data-testid="chart-zoom-selection"
				/>
			)}
		</ZIndexLayer>
	);
}
