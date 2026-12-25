import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import {
	allowlistGatesEveryPath,
	resolveGrantBand,
} from '@/features/instance/config/roles/operations/operationsCatalog';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { everyMemberRuns } from '@/lib/everyMemberRuns';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';

const gatesStructureUser = (version: string | undefined) => allowlistGatesEveryPath(resolveGrantBand(version ?? ''));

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
	});
	const registrationInfo = useQuery({
		...getRegistrationInfoQueryOptions(instanceParams),
		enabled: enabled && !isClusterPage,
	});

	if (!enabled) {
		return undefined;
	}
	// `isFetched`, not `isPending`: refetching a failed read makes it pending again, which would hide what is shown.
	if (isClusterPage) {
		// The record, since a cluster's address answers `registration_info` for whichever member runs first.
		return cluster.isFetched ? everyMemberRuns(cluster.data?.instances ?? [], gatesStructureUser) : undefined;
	}
	return registrationInfo.isFetched ? gatesStructureUser(registrationInfo.data?.version) : undefined;
}
