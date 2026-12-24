import { ActivityList } from '@/components/activity/ActivityList';
import { useActivities } from '@/hooks/useActivities';
import { type Activity, pageOf } from '@/lib/activity/activityStore';
import { useLocation } from '@tanstack/react-router';
import { useState } from 'react';

/**
 * An import ends by moving on to its table, where its success has to show too. It first waits for the list of tables,
 * for as long as an instance request may take (60 seconds).
 */
const CARRIED_OVER_MS = 65_000;

/**
 * What the person started on this page, so they see whether it worked without opening the bell. An unknown outcome
 * follows them to other pages until it is dismissed. A success shows only for the visit it ended in: whoever comes back
 * later finds it in the bell.
 */
export function ActivityStrip({ className }: { className?: string }) {
	const activities = useActivities();
	const page = useLocation({ select: ({ href }) => pageOf(href) });
	const [visit, setVisit] = useState(() => ({ page, since: Date.now() }));
	if (visit.page !== page) {
		setVisit({ page, since: Date.now() });
	}

	const latestSuccess = activities.reduce<Activity | undefined>(
		(latest, activity) =>
			activity.state === 'succeeded' && activity.page === page && (activity.endedAt ?? 0) > (latest?.endedAt ?? 0)
				? activity
				: latest,
		undefined,
	);
	const shown = activities.filter((activity) =>
		activity.state === 'unknown'
		|| (activity.page === page
			&& (activity.state !== 'succeeded'
				|| (activity === latestSuccess && (activity.endedAt ?? 0) >= visit.since - CARRIED_OVER_MS)))
	);
	return (
		<div className={shown.length ? className : undefined}>
			<ActivityList
				activities={shown}
				label="Activity on this page"
				page={page}
				className="rounded-md border border-border bg-card dark:bg-black-dark"
			/>
		</div>
	);
}
