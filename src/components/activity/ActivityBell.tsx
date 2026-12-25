import { ActivityCard } from '@/components/activity/ActivityCard';
import { ActivityList } from '@/components/activity/ActivityList';
import { notificationBellLabel, notificationPanelProps } from '@/components/activity/notificationPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdownMenu';
import { useActivities, useActivitySummary } from '@/hooks/useActivities';
import { type Activity, clearEndedActivities, needsAttention, tuckActivities } from '@/lib/activity/activityStore';
import { Link } from '@tanstack/react-router';
import { BellIcon, LoaderCircleIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const SHOWN_IN_BELL = 5;

export function ActivityRunningMark({ running }: { running: number }) {
	return running > 0
		? (
			<LoaderCircleIcon
				aria-hidden="true"
				className="absolute right-0 bottom-0 size-3.5! animate-spin rounded-full bg-background text-primary motion-reduce:animate-none dark:text-white"
			/>
		)
		: null;
}

export function ActivityMenuSection({ onNavigate }: { onNavigate: () => void }) {
	const activities = useActivities();
	const { running, needsAttention: count } = useActivitySummary();
	// The card's Details and Hide both send people here, so neither a result that needs attention nor running work is cut.
	const shown = [...activities].sort((a, b) => rank(a) - rank(b)).slice(0, Math.max(SHOWN_IN_BELL, count + running));
	return (
		<>
			<OpenList activities={shown} onNavigate={onNavigate} />
			{activities.length > shown.length && (
				<Link
					to="/notifications"
					onClick={onNavigate}
					className="block border-t border-border px-4 py-2 text-center text-xs font-medium text-primary hover:underline dark:text-white"
				>
					See all {activities.length} in Activity
				</Link>
			)}
			{activities.length > 0 && <div className="border-t border-border" />}
		</>
	);
}

function rank(activity: Activity): number {
	return needsAttention(activity) ? 0 : activity.state === 'running' ? 1 : 2;
}

/** Whoever opened it has seen the results in it, so the card doesn't bring those out again. */
function OpenList({ activities, onNavigate }: { activities: readonly Activity[]; onNavigate: () => void }) {
	useEffect(() => {
		tuckActivities(activities.filter(({ state }) => state !== 'running').map(({ id }) => id));
	}, [activities]);
	return <ActivityList activities={activities} label="Activity" onNavigate={onNavigate} />;
}

/** Local Studio's bell. It has no system notices and no notifications page, so the whole list is here. */
export function ActivityBell() {
	const [open, setOpen] = useState(false);
	const bell = useRef<HTMLButtonElement>(null);
	const { running, needsAttention: count } = useActivitySummary();
	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					ref={bell}
					variant="ghost"
					size="icon"
					className="relative"
					aria-haspopup="dialog"
					aria-label={notificationBellLabel(count, running, 'Activity')}
				>
					<BellIcon />
					<ActivityRunningMark running={running} />
					{count > 0 && (
						<Badge
							variant="destructive"
							className="absolute -top-1 -right-1 h-4 min-w-4 justify-center rounded-full px-1 text-[10px] leading-none"
						>
							{count > 9 ? '9+' : count}
						</Badge>
					)}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-96 max-w-[calc(100vw-1rem)] p-0"
				{...notificationPanelProps}
				aria-label="Activity"
			>
				<LocalActivity onNavigate={() => setOpen(false)} />
			</DropdownMenuContent>
			<ActivityCard bell={bell} listOpen={open} onOpenList={() => setOpen(true)} />
		</DropdownMenu>
	);
}

function LocalActivity({ onNavigate }: { onNavigate: () => void }) {
	const activities = useActivities();
	return (
		<>
			<div className="flex items-center justify-between border-b border-border px-4 py-3">
				<h2 className="text-sm font-semibold">Activity</h2>
				<ClearEndedButton />
			</div>
			{!activities.length && (
				<p className="px-4 py-8 text-center text-sm text-muted-foreground">
					Restarts, imports, and exports you start show here.
				</p>
			)}
			<OpenList activities={activities} onNavigate={onNavigate} />
		</>
	);
}

export function ClearEndedButton() {
	const clearable = useActivities().some(({ state }) => state !== 'running' && state !== 'unknown');
	return clearable
		? (
			<Button
				variant="ghost"
				size="sm"
				title="Clears what is done, failed or cancelled. Unknown outcomes stay until you dismiss each one."
				onClick={(event) => {
					// This button leaves with what it cleared.
					event.currentTarget.closest<HTMLElement>('[tabindex="-1"]')?.focus();
					clearEndedActivities();
				}}
			>
				Clear finished
			</Button>
		)
		: null;
}
