import { useState } from 'react';

const dismissedKey = (clusterId: string) => `studio.dismissedClusterUpdate.${clusterId}`;

function readDismissed(clusterId: string): string | null {
	try {
		return window.localStorage.getItem(dismissedKey(clusterId));
	} catch {
		return null;
	}
}

/** Stored per cluster, so a notice dismissed on the clusters list stays dismissed on the cluster's own pages. */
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
