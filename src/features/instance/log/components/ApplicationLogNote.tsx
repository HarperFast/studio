import { Button } from '@/components/ui/button';
import type { LogFileName } from '../logView';

/** What a search for an application's name finds in the file it reads, and what it misses. */
export function ApplicationLogNote({ application, logName, isNewestOnly, onLogNameChange }: {
	application: string;
	/** The file searched, or `undefined` where the page offers no choice, as if Harper wrote everything to one. */
	logName: LogFileName | undefined;
	isNewestOnly: boolean;
	onLogNameChange: (logName: LogFileName) => void;
}) {
	const isSystemLog = logName === 'system.log';
	return (
		<div role="note" className="max-w-4xl space-y-2 text-sm text-muted-foreground">
			<p>
				Showing lines that contain “{application}”
				{logName && (isSystemLog ? ' in the system log' : ' in the application log')}. Harper adds the application's
				name to {isSystemLog
					? (
						<>
							lines a plugin writes with{' '}
							<code>scope.logger</code>. The errors Harper logs itself, such as one a request threw, don't have it
							unless their text mentions it, so clear the search to find the rest.
						</>
					)
					: (
						<>
							lines written with the <code>logger</code> imported from <code>harper</code>
							{!logName && (
								<>
									{' '}or a plugin's <code>scope.logger</code>
								</>
							)}. Lines from the global <code>logger</code> and <code>console.log</code>{' '}
							don't have it, so clear the search to find those. <code>console.log</code> writes here only when Harper's
							{' '}
							<code>logging.console</code> setting is on.
						</>
					)}
				{isNewestOnly
					&& ' Only the newest part of the log is searched: choose “Custom range” to look further back.'}
			</p>
			{logName && (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<span>
						{isSystemLog
							? (
								<>
									Lines from <code>logger</code>, imported or global, are in the application log.
								</>
							)
							: (
								<>
									A plugin's <code>scope.logger</code> lines, and errors Harper logs itself, can be in the system log.
								</>
							)}
					</span>
					<Button
						size="sm"
						variant="defaultOutline"
						onClick={() => onLogNameChange(isSystemLog ? 'hdb.log' : 'system.log')}
					>
						{isSystemLog ? 'Search the application log' : 'Search the system log'}
					</Button>
				</div>
			)}
		</div>
	);
}
