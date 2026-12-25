import { useState } from 'react';

const dismissedKey = (clusterId: string) => `studio.dismissedClusterUpdate.${clusterId}`;

function readDismissed(clusterId: string): string | null {
	try {
		return window.localStorage.getItem(dismissedKey(clusterId));
	} catch {
		return null;
	}
}

/** The last ended workflow whose notice was dismissed for this cluster, on any page, and how to dismiss another. */
export function useDismissedClusterWorkflow(
	clusterId: string | undefined,
): [dismissedId: string | null, dismiss: (workflowId: string) => void] {
	const [dismissedHere, setDismissedHere] = useState<Record<string, string>>({});
	if (!clusterId) { return [null, () => {}]; }
	return [dismissedHere[clusterId] ?? readDismissed(clusterId), (workflowId) => {
		try {
			window.localStorage.setItem(dismissedKey(clusterId), workflowId);
		} catch {
			// Storage is unavailable, so the dismissal lasts for this visit.
		}
		setDismissedHere((prior) => ({ ...prior, [clusterId]: workflowId }));
	}];
}
