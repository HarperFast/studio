import { ClearEndedButton } from '@/components/activity/ActivityBell';
import { ActivityList } from '@/components/activity/ActivityList';
import { useActivities } from '@/hooks/useActivities';
import { cn } from '@/lib/cn';

export function ActivitySection() {
	const activities = useActivities();
	return (
		<section
			aria-label="Activity"
			tabIndex={-1}
			className={cn('outline-none', activities.length > 0 && 'mt-6 mb-8')}
		>
			{activities.length > 0 && (
				<div className="mb-3">
					<div className="flex min-h-9 items-center justify-between gap-2">
						<h2 className="text-lg font-medium">Activity</h2>
						<ClearEndedButton />
					</div>
					<p className="text-sm text-muted-foreground">
						Restarts, imports, and other work you started in this tab. Other tabs list their own. Signing out clears it.
					</p>
				</div>
			)}
			<ActivityList
				activities={activities}
				label="Activity list"
				className="rounded-md border border-border bg-card dark:bg-black-dark"
			/>
		</section>
	);
}
