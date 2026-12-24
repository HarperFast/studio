import type { Instance } from '@/integrations/api/api.patch';

/** False only for an instance that is gone for good. A stopped one can start and answer. */
export function mayAnswer(instance: Instance): boolean {
	if (instance.status === 'REMOVED') {
		return false;
	}
	return !(instance.status === 'TERMINATED' && instance.terminationConfirmedAt);
}

/** `reportedVersion` is null while an upgrade replaces Harper; an absent one is unknown. Both fail closed. */
export function memberRuns(instance: Instance, supports: (version: string | undefined) => boolean): boolean {
	return supports(instance.version) && supports(instance.reportedVersion ?? undefined);
}

/** Whether every instance that may answer at a cluster's address runs a Harper that `supports` accepts. */
export function everyMemberRuns(
	members: readonly Instance[],
	supports: (version: string | undefined) => boolean,
): boolean {
	const answering = members.filter(mayAnswer);
	return answering.length > 0 && answering.every((instance) => memberRuns(instance, supports));
}
