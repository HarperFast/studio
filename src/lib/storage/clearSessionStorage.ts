import { forgetActivities } from '@/lib/activity/activityStore';
import { forgetSessionValues } from '@/lib/storage/sessionStorageStore';

export function clearSessionStorage(): void {
	try {
		sessionStorage.clear();
	} finally {
		forgetSessionValues();
		forgetActivities();
	}
}
