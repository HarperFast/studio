// Central manager's `assertDeletable` (cluster/services/delete/admission.js) refuses a delete in these statuses: 400 while
// provisioning or updating, 409 while a cluster-wide container op is in flight. It admits TERMINATING, because a repeated
// delete is how an abandoned one is finished, so that status must never be added here.
const REFUSED = new Map([
	['PROVISIONING', 'Available once provisioning finishes.'],
	['UPDATING', 'Available once the update finishes.'],
	['STARTING', 'Available once the cluster has started.'],
	['STOPPING', 'Available once the cluster has stopped.'],
	['RESTARTING', 'Available once the restart finishes.'],
]);

/** Why Terminate (Remove, for a self-hosted cluster) is unavailable in this status, or undefined when it is offered. */
export function terminateRefusal(status: string | undefined): string | undefined {
	return status ? REFUSED.get(status) : undefined;
}
