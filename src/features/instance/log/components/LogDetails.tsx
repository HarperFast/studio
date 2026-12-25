import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { cn } from '@/lib/cn';
import { useId } from 'react';
import { LogFilters } from '../logView';
import { LogTimestamp } from './LogTimestamp';

export function LogDetails({ log, source, compact }: {
	log: ReadLogItem;
	source: LogFilters['log_name'];
	/** Fits the panel's width however wide its table is, with the message first: a short panel has little room below it. */
	compact?: boolean;
}) {
	const shortcutId = useId();
	const message = log.message ?? '';
	return (
		<div
			className={cn(
				'border-l-2 border-primary bg-muted/20 text-sm',
				compact ? 'sticky left-0 flex w-[100cqw] flex-col gap-3 p-3' : 'space-y-3 p-4',
			)}
		>
			<p id={shortcutId} className="text-[11px] leading-4 text-muted-foreground">↑/↓ to navigate logs</p>
			<dl
				className={cn(
					'grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-4',
					compact && 'order-last grid-cols-2',
				)}
			>
				{Object.entries({
					Timestamp: <LogTimestamp value={log.timestamp} />,
					Level: log.level,
					Thread: log.thread || '—',
					Node: log.node || 'Local',
					'Log file': source ?? 'hdb.log',
					Tags: log.tags?.join(', ') || '—',
				}).map(([label, value]) => (
					<div
						key={label}
						className={cn('min-w-0', label === 'Timestamp' && (compact ? 'col-span-2' : 'sm:col-span-2'))}
					>
						<dt className="text-muted-foreground">{label}</dt>
						<dd className="mt-1 break-all font-mono select-text">{value}</dd>
					</div>
				))}
			</dl>
			<pre
				className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-6 select-text"
				aria-label="Full log message"
				aria-describedby={shortcutId}
				tabIndex={0}
			>{message}</pre>
		</div>
	);
}
