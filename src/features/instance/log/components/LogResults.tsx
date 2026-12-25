import { useLocalStorage } from '@/hooks/useLocalStorage';
import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { ComponentProps, useCallback } from 'react';
import { useLogResults } from '../hooks/useLogResults';
import { LogsDataTable } from '../LogsDataTable';

const NO_LOGS: ReadLogItem[] = [];

/** The order everyone's log rows are shown in, shared by the Logs page and the Applications log panel. */
export function useLogOrder() {
	const [reversed, setReversed] = useLocalStorage<boolean>(LocalStorageKeys.LogsOrderReversed, false);
	const reverse = useCallback(() => setReversed(value => !value), [setReversed]);
	return { reversed, reverse };
}

/**
 * The log table, and the gestures that tell `useLogViewport` someone is reading: any of them holds the
 * list where it is while new lines arrive.
 */
export function LogResults({ view, className, ...table }:
	& { view: ReturnType<typeof useLogResults>; className?: string }
	& Pick<
		ComponentProps<typeof LogsDataTable>,
		'source' | 'reversed' | 'onReverse' | 'selectedKey' | 'compact' | 'emptyMessage'
	>)
{
	return (
		<section
			className={className}
			aria-label="Log results"
			onScrollCapture={event => {
				if (event.target === view.containerRef.current) { view.onScroll(); }
			}}
			onPointerDownCapture={event => {
				if (event.target === view.containerRef.current) { view.onScrollIntent(); }
			}}
			onWheelCapture={view.onWheel}
			onTouchMoveCapture={view.onScrollIntent}
			onKeyDown={event => {
				if (
					!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey
					&& !(event.target as HTMLElement).closest('input, textarea, select, [contenteditable], [role=menu]')
					&& ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)
				) {
					const element = view.containerRef.current;
					if (!element) { return; }
					if (event.key === ' ' && (event.target as HTMLElement).closest('button, [role=button], [role=switch]')) {
						return;
					}
					const upward = ['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey);
					if (
						upward
							? element.scrollTop <= 0
							: element.scrollHeight - element.clientHeight - element.scrollTop <= 1
					) { return; }
					view.onScrollIntent();
				}
			}}
		>
			<LogsDataTable
				{...table}
				data={view.loading ? NO_LOGS : view.displayedLogs}
				expandedKeys={view.expandedKeys}
				onExpandedChange={view.setExpandedKeys}
				containerRef={view.containerRef}
				onInspect={view.onInspect}
			/>
		</section>
	);
}
