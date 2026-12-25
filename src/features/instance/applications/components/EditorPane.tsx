import { newApplication } from '@/features/instance/applications/components/ApplicationsSidebar/specialItems';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { useResizableLogPanel } from '@/features/instance/applications/hooks/useResizableLogPanel';
import { useInstanceOperationPermission } from '@/hooks/useInstanceOperationPermission';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { cx } from 'class-variance-authority';
import { type RefCallback, useCallback, useId, useRef } from 'react';
import { ContentActions } from './ContentActions';
import { ContentViewer } from './ContentViewer';
import { LogPanel } from './LogPanel';

/** What is open, beside the file tray, with the log panel below it when someone has opened that. */
export function EditorPane({ sidebarRef, isResizingSidebar, toggledSidebar, toggleSidebar }: {
	sidebarRef: RefCallback<HTMLElement>;
	isResizingSidebar: boolean;
	toggledSidebar: boolean;
	toggleSidebar: () => void;
}) {
	const { openedEntry } = useEditorView();
	const canReadLog = useInstanceOperationPermission('read_log');
	const [keepLogsOpen, setKeepLogsOpen] = useLocalStorage(LocalStorageKeys.ApplicationsLogPanelOpen, false);
	const logPane = useResizableLogPanel();
	const logsButtonRef = useRef<HTMLButtonElement>(null);
	const logPanelId = useId();
	const offersLogs = canReadLog && !!openedEntry && openedEntry.path !== newApplication;
	// Storage holds whatever JSON is under the key.
	const logsOpen = offersLogs && keepLogsOpen === true;

	const { paneRef } = logPane;
	const contentRef = useCallback((node: HTMLElement | null) => {
		const detachSidebar = sidebarRef(node);
		const detachLogs = paneRef(node);
		return () => {
			detachSidebar?.();
			detachLogs?.();
		};
	}, [sidebarRef, paneRef]);

	const besideSidebar = cx(
		!isResizingSidebar && 'transition-[left]',
		'md:left-[var(--app-sidebar-width)]',
		toggledSidebar && 'sm:left-[var(--app-sidebar-width)]',
	);

	return (
		<>
			<div
				ref={contentRef}
				className={cx(
					'applications-content',
					'overflow-y-auto overflow-x-hidden',
					'fixed top-[calc(--spacing(32)+var(--instance-notices-height,0px))] right-0 left-0',
					logsOpen
						? 'bottom-[calc(var(--notification-banner-height)+var(--app-log-panel-height))]'
						: 'bottom-(--notification-banner-height)',
					besideSidebar,
				)}
			>
				<ContentViewer />
				<ContentActions
					toggledSidebar={toggledSidebar}
					toggleSidebar={toggleSidebar}
					logs={offersLogs
						? {
							open: logsOpen,
							toggle: () => setKeepLogsOpen(!logsOpen),
							buttonRef: logsButtonRef,
							panelId: logPanelId,
						}
						: undefined}
				/>
			</div>
			{logsOpen && (
				<div
					ref={sidebarRef}
					className={cx('fixed right-0 bottom-(--notification-banner-height) left-0', besideSidebar)}
				>
					<LogPanel
						id={logPanelId}
						pane={logPane}
						onClose={() => {
							setKeepLogsOpen(false);
							logsButtonRef.current?.focus();
						}}
					/>
				</div>
			)}
		</>
	);
}
