import { toMs } from '@/features/notifications/notificationHelpers';
import type { NoticeStep } from '@/features/notifications/organizationNotices';

/** An organization notice's steps, oldest first: an upgrade cycle's whole story on one notice. */
export function NoticeTimeline({ steps }: { steps: NoticeStep[] }) {
	return (
		<ol aria-label="Timeline" className="mt-3 space-y-2 border-l border-border pl-4">
			{steps.map((step) => {
				const at = toMs(step.at);
				// A digit string past the Date range parses to a number but not to a date.
				const time = at === null ? null : new Date(at);
				const valid = time !== null && Number.isFinite(time.getTime());
				return (
					<li key={step.key} className="relative text-sm">
						<span
							aria-hidden="true"
							className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-muted-foreground"
						/>
						{valid && (
							<time dateTime={time.toISOString()} className="block text-xs text-muted-foreground">
								{time.toLocaleString()}
							</time>
						)}
						<span className="break-words text-foreground">{step.message}</span>
					</li>
				);
			})}
		</ol>
	);
}
