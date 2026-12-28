import {
	type Activity,
	type ActivitySummary,
	getActivities,
	getActivitySummary,
	subscribeToActivities,
} from '@/lib/activity/activityStore';
import { useSyncExternalStore } from 'react';

export function useActivities(): readonly Activity[] {
	return useSyncExternalStore(subscribeToActivities, getActivities);
}

export function useActivitySummary(): ActivitySummary {
	return useSyncExternalStore(subscribeToActivities, getActivitySummary);
}
