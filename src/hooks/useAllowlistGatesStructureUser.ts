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
 * `undefined` while that is loading; a version nobody can read makes it false.
 */
export function useAllowlistGatesStructureUser(enabled: boolean): boolean | undefined {
	const instanceParams = useInstanceClientIdParams();
	const { clusterId, instanceId }: { clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const isClusterPage = instanceParams.entityType === 'cluster';
	// Every menu that opens asks again, so not the query's own two seconds.
	const cluster = useQuery({ ...getClusterInfoQueryOptions(enabled && clusterId), staleTime: 60_000 });
	const registrationInfo = useQuery({
		...getRegistrationInfoQueryOptions(instanceParams),
		enabled: enabled && !isClusterPage,
	});

	const reachable = (cluster.data?.instances ?? []).filter(({ id }) => isClusterPage || id === instanceId);
	if (everyMemberRuns(reachable, gatesStructureUser)) {
		return true;
	}
	// Local Studio has no cluster, so there is no record to wait for.
	const isLoading = (clusterId !== undefined && cluster.isPending) || (!isClusterPage && registrationInfo.isPending);
	if (isLoading) {
		return undefined;
	}
	// A cluster's address answers for whichever member runs first, and the page's loader has cached that answer.
	return !isClusterPage && gatesStructureUser(registrationInfo.data?.version);
}
