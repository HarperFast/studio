import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

const subscribe = (onChange: () => void) => onlineManager.subscribe(onChange);
const isOffline = () => !onlineManager.isOnline();

/** The same signal React Query pauses reads on, so the page never disagrees with what is waiting. */
export function useIsOffline(): boolean {
	return useSyncExternalStore(subscribe, isOffline);
}
