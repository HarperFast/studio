import { clampPaneSize, maxPaneSize, type ResizablePaneOptions, useResizablePane } from '@/hooks/useResizablePane';

export interface ResizableSidebarOptions extends Pick<ResizablePaneOptions, 'storageKey' | 'cssVariable'> {
	defaultWidth: number;
	minWidth: number;
}

/** Half the viewport, so the main pane keeps the larger share — but never below the minimum. */
export function maxSidebarWidth(minWidth: number, viewportWidth: number): number {
	return maxPaneSize(minWidth, viewportWidth);
}

export function clampSidebarWidth(
	width: number,
	viewportWidth: number,
	{ minWidth, defaultWidth }: Pick<ResizableSidebarOptions, 'minWidth' | 'defaultWidth'>,
): number {
	return clampPaneSize(width, viewportWidth, { minSize: minWidth, defaultSize: defaultWidth });
}

/** {@link useResizablePane} for a sidebar on the left: attach `sidebarRef` to every element that reads `cssVariable`. */
export function useResizableSidebar({ storageKey, defaultWidth, minWidth, cssVariable }: ResizableSidebarOptions) {
	const { size, minSize, maxSize, paneRef, ...pane } = useResizablePane({
		storageKey,
		defaultSize: defaultWidth,
		minSize: minWidth,
		cssVariable,
		edge: 'right',
	});
	return { ...pane, width: size, minWidth: minSize, maxWidth: maxSize, sidebarRef: paneRef };
}
