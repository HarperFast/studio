import { Button } from '@/components/ui/button';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { useResizableLogPanel } from '@/features/instance/applications/hooks/useResizableLogPanel';
import { LogResults, useLogOrder } from '@/features/instance/log/components/LogResults';
import { useInstanceLogs } from '@/features/instance/log/hooks/useInstanceLogs';
import { useLogResults } from '@/features/instance/log/hooks/useLogResults';
import { DEFAULT_LOG_FILTERS, LOG_LEVELS, type LogFilters } from '@/features/instance/log/logView';
import { cn } from '@/lib/cn';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { Link, useParams } from '@tanstack/react-router';
import { XIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

/**
 * The instance's log under the editor. Mounted only while it is open, because mounting is what starts the reads.
 *
 * It can't narrow the log to the open application: Harper tags only some of a component's own lines with its name
 * (see the applications DESIGN.md), so it says what it covers instead.
 */
export function LogPanel({ id, pane, onClose }: {
	id: string;
	pane: ReturnType<typeof useResizableLogPanel>;
	onClose: () => void;
}) {
	const params = useInstanceClientIdParams();
	const routeParams = useParams({ strict: false });
	const covers = params.entityType === 'cluster' ? 'cluster' : 'instance';
	const [level, setLevel] = useState<LogFilters['level']>(DEFAULT_LOG_FILTERS.level);
	const logFilters = useMemo(() => ({ ...DEFAULT_LOG_FILTERS, level }), [level]);
	const { logs, isLoading, refetch, transport, failed } = useInstanceLogs({
		params,
		logFilters,
		replicated: covers === 'cluster',
		live: true,
		stream: covers === 'instance',
		pollBesideStream: true,
		reportsOwnFailure: true,
	});
	const { reversed, reverse } = useLogOrder();
	const view = useLogResults({
		incoming: logs,
		queryKey: JSON.stringify([params.entityId, logFilters]),
		reversed,
		node: '*',
		thread: '*',
		loading: isLoading,
	});
	const levelLabel = LOG_LEVELS.find(({ value }) => value === level)?.label;
	const emptyMessage = isLoading
		? 'Loading logs…'
		: failed
		? 'Nothing has loaded yet.'
		: level === 'undefined'
		? 'The log is empty. New lines appear here as they are written.'
		: `The latest lines have nothing at the ${levelLabel} level. New ones appear here as they are written.`;
	const description = [
		covers === 'cluster'
			? 'Every instance in this cluster, not only this application'
			: 'The whole instance, not only this application',
		transport === 'polling' && 'Updates every 5 seconds',
	].filter(Boolean).join(' · ');

	return (
		<section
			id={id}
			aria-label="Logs"
			ref={pane.paneRef}
			className="relative flex h-[var(--app-log-panel-height)] flex-col border-t border-border bg-card text-foreground"
		>
			<div
				role="separator"
				tabIndex={0}
				aria-orientation="horizontal"
				aria-label="Resize logs"
				aria-valuenow={pane.size}
				aria-valuemin={pane.minSize}
				aria-valuemax={pane.maxSize}
				onPointerDown={pane.startResizing}
				onKeyDown={pane.handleKeyDown}
				className={cn(
					'absolute top-0 right-0 left-0 z-20 h-1 cursor-row-resize touch-none outline-none pointer-coarse:-top-4 pointer-coarse:h-5',
					'hover:bg-violet-400/60 focus-visible:bg-violet-500/80 dark:hover:bg-violet-500/60 transition-colors',
					pane.isResizing && 'bg-violet-400/60 dark:bg-violet-500/60',
				)}
			/>
			<div className="flex flex-wrap items-center gap-x-3 border-b border-border px-3 py-1 text-xs">
				<h2 className="text-sm font-medium">Logs</h2>
				<p
					className="order-last basis-full pb-1 text-muted-foreground md:order-none md:min-w-0 md:flex-1 md:basis-0 md:truncate md:pb-0"
					title={description}
				>
					{description}
				</p>
				<div className="ml-auto flex items-center gap-1">
					<select
						aria-label="Level"
						value={level ?? undefined}
						onChange={event => setLevel(event.target.value as LogFilters['level'])}
						className="h-8 rounded-md border border-input bg-background px-2 text-xs"
					>
						{LOG_LEVELS.map(({ value, label }) => (
							<option key={value} value={value}>{value === 'undefined' ? 'All levels' : label}</option>
						))}
					</select>
					<Button asChild variant="ghost" size="sm">
						<Link to={buildAbsoluteLinkToPage(routeParams, 'logs')}>Open Logs page</Link>
					</Button>
					<Button type="button" variant="ghost" size="sm" aria-label="Close logs" title="Close logs" onClick={onClose}>
						<XIcon />
					</Button>
				</div>
			</div>
			{failed && (
				<div role="alert" className="flex items-center gap-3 border-b border-destructive px-3 py-1 text-sm">
					{logs.length ? 'Could not refresh the logs. The newest lines may be missing.' : 'Could not load logs.'}
					<Button size="sm" variant="defaultOutline" onClick={() => void refetch()}>Retry</Button>
				</div>
			)}
			<div className="relative min-h-0 flex-1">
				<LogResults
					className="h-full"
					view={view}
					source={logFilters.log_name}
					reversed={reversed}
					onReverse={reverse}
					compact={covers}
					emptyMessage={emptyMessage}
				/>
				{(view.away || view.skipsEntries) && (
					<div
						className={cn(
							'pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center gap-1 px-4',
							// At the end of an oldest-first list, nothing can be scrolled out from under the bottom.
							reversed && !view.away ? 'top-12' : 'bottom-3',
						)}
					>
						{view.skipsEntries && (
							<p className="rounded-md border border-border bg-card px-2 py-0.5 text-xs text-muted-foreground">
								Some lines before the latest may be missing.
							</p>
						)}
						{view.away && (
							<Button size="sm" className="pointer-events-auto" onClick={view.jumpToLatest}>
								Jump to latest
							</Button>
						)}
					</div>
				)}
			</div>
		</section>
	);
}
