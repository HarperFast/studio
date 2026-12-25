import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import {
	allowlistGatesEveryPath,
	resolveGrantBand,
} from '@/features/instance/config/roles/operations/operationsCatalog';
import type { Cluster } from '@/integrations/api/api.patch';
import {
	getRegistrationInfoQueryOptions,
	type RegistrationInfoResponse,
} from '@/integrations/api/instance/status/getRegistrationInfo';
import { everyMemberRuns } from '@/lib/everyMemberRuns';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';

const versionGates = (version: string | undefined) => allowlistGatesEveryPath(resolveGrantBand(version ?? ''));
const everyMemberGates = ({ instances }: Cluster) => everyMemberRuns(instances ?? [], versionGates);
const instanceGates = ({ version }: RegistrationInfoResponse) => versionGates(version);

/**
 * Whether every Harper this page may reach is known to check a role's operations list before `structure_user`.
 * `undefined` when not enabled and until the first read settles; a version nobody can read makes it false.
 */
export function useAllowlistGatesStructureUser(enabled: boolean): boolean | undefined {
	const instanceParams = useInstanceClientIdParams();
	const { clusterId }: { clusterId?: string } = useParams({ strict: false });
	const isClusterPage = instanceParams.entityType === 'cluster';
	const cluster = useQuery({
		...getClusterInfoQueryOptions(enabled && isClusterPage && clusterId),
		// Every menu that opens mounts another reader.
		staleTime: 60_000,
		select: everyMemberGates,
	});
	const instance = useQuery({
		...getRegistrationInfoQueryOptions(instanceParams),
		enabled: enabled && !isClusterPage,
		select: instanceGates,
	});

	// `isFetched`, not `isPending`: refetching a failed read makes it pending again, which would hide what is shown.
	const clusterAnswer = cluster.isFetched ? cluster.data === true : undefined;
	const instanceAnswer = instance.isFetched ? instance.data === true : undefined;
	// A cluster's address answers `registration_info` for whichever member runs first, so its page needs the record.
	const answer = isClusterPage ? clusterAnswer : instanceAnswer;
	return enabled ? answer : undefined;
}
