import { Button } from '@/components/ui/button';
import { UtcTime } from '@/components/UtcTime';
import { stepOutcome } from '@/features/notifications/notices';
import { SEVERITY_CONFIG, toMs } from '@/features/notifications/notificationHelpers';
import type { NoticeStep } from '@/features/notifications/organizationNotices';
import { cn } from '@/lib/cn';
import { toInstant } from '@/lib/utcTime';
import { useState } from 'react';

/** The latest steps show; earlier ones open on request, so a long cycle doesn't bury the next notice. */
const RECENT_STEPS = 5;

/** An organization notice's steps, oldest first: an upgrade cycle's whole story on one notice. */
export function NoticeTimeline({ steps }: { steps: NoticeStep[] }) {
	const [all, setAll] = useState(false);
	const hidden = all ? 0 : Math.max(0, steps.length - RECENT_STEPS);
	return (
		<div className="mt-3 space-y-2">
			{hidden > 0 && (
				<Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setAll(true)}>
					Show the full timeline ({hidden} earlier {hidden === 1 ? 'step' : 'steps'})
				</Button>
			)}
			<ol aria-label="Timeline" className="space-y-2 border-l border-border pl-4">
				{steps.slice(hidden).map((step) => {
					const outcome = stepOutcome(step);
					// A digit string past the Date range parses to a number but not to a date.
					const at = toInstant(toMs(step.at));
					return (
						<li key={step.key} className="relative text-sm">
							<span
								aria-hidden="true"
								className={cn(
									'absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-muted-foreground',
									outcome?.severity === 'critical' && 'bg-destructive',
								)}
							/>
							{at && <UtcTime value={at.getTime()} className="block text-xs text-muted-foreground" />}
							{outcome && (
								<span className={cn('mr-1 font-medium', SEVERITY_CONFIG[outcome.severity].iconClass)}>
									{outcome.label}:
								</span>
							)}
							<span className="break-words text-foreground">{step.message}</span>
						</li>
					);
				})}
			</ol>
		</div>
	);
}
