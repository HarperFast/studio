import { type ResizablePaneOptions, useResizablePane } from '@/hooks/useResizablePane';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';

const LOG_PANEL: ResizablePaneOptions = {
	storageKey: LocalStorageKeys.ApplicationsLogPanelHeight,
	defaultSize: 280,
	/** Room for the panel's header, the column names and two rows. */
	minSize: 160,
	cssVariable: '--app-log-panel-height',
	edge: 'top',
	/** The page's header and navigation, above the editor. */
	reserved: 128,
	/** The editor's toolbar, which has the button that closes the panel, and two lines of the file. */
	mainMinSize: 80,
};

export function useResizableLogPanel() {
	return useResizablePane(LOG_PANEL);
}
