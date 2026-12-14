import { toMs } from '@/features/notifications/notificationHelpers';
import type { NoticeStep } from '@/features/notifications/organizationNotices';

/** An organization notice's steps, oldest first: an upgrade cycle's whole story on one notice. */
export function NoticeTimeline({ steps }: { steps: NoticeStep[] }) {
	return (
		<ol aria-label="Timeline" className="mt-3 space-y-2 border-l border-border pl-4">
			{steps.map((step) => {
				const at = toMs(step.at);
				return (
					<li key={step.key} className="relative text-sm">
						<span
							aria-hidden="true"
							className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-muted-foreground"
						/>
						{at !== null && (
							<time dateTime={new Date(at).toISOString()} className="block text-xs text-muted-foreground">
								{new Date(at).toLocaleString()}
							</time>
						)}
						<span className="break-words text-foreground">{step.message}</span>
					</li>
				);
			})}
		</ol>
	);
}
