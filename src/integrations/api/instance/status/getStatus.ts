import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { repeatReadTimeout } from '@/react-query/repeatReadTimeout';
import { queryOptions } from '@tanstack/react-query';

export interface SystemStatus {
	id: 'availability' | 'maintenance' | 'primary' | string;
	status: 'Available' | 'Unavailable' | string;
	__updatedtime__: number;
	__createdtime__: number;
}

const enum ComponentStatusName {
	'hdb.http' = 'hdb.http',
	'hdb.authentication' = 'hdb.authentication',
	'hdb.replication' = 'hdb.replication',
	'hdb.logging' = 'hdb.logging',
	'hdb.mqtt' = 'hdb.mqtt',
	'hdb.operationsApi' = 'hdb.operationsApi',
	'status-check.rest' = 'status-check.rest',
	'status-check.jsResource' = 'status-check.jsResource',
}

interface ComponentStatus {
	name: ComponentStatusName | string;
	componentName: ComponentStatusName | string;
	status: 'healthy' | string;
	lastChecked: {
		workers: Record<string, number>;
		main: number;
	};
}

interface StatusResponse {
	systemStatus: SystemStatus[];
	restartRequired: boolean;
	componentStatus: ComponentStatus[];

	[key: string]: unknown;
}

/** `get_status` / `set_status` first shipped in Harper 4.6; an older instance rejects the
 *  operation with a 400 on every poll. */
const GET_STATUS_MIN_VERSION = '4.6.0';

export function supportsGetStatus(harperVersion: string | undefined): boolean {
	return !!harperVersion && wasAReleasedBeforeB(GET_STATUS_MIN_VERSION, harperVersion);
}

/** Unlike `!supportsGetStatus`, false for a version that is missing or doesn't parse. */
export function predatesGetStatus(harperVersion: string | undefined): boolean {
	return !!harperVersion && !supportsGetStatus(harperVersion)
		&& wasAReleasedBeforeB(harperVersion, GET_STATUS_MIN_VERSION);
}

export function getStatusQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig, enabled?: boolean) {
	return queryOptions({
		queryKey: ['get_status', entityId] as const,
		staleTime: 9_000,
		// An instance the user can't operate answers 403 on every poll — stop the
		// timer instead of re-asking every 10s (one such row emitted 348 doomed
		// requests in under an hour).
		refetchInterval: pollUnlessForbidden(10_000),
		// Without this the default `retry: 3` would swallow the first three 403s into
		// `failureReason`, so the poll above could not stop until ~30s (and 3 more
		// doomed requests) later, given the 10s retryDelay.
		retry: retryUnlessRejected(),
		retryDelay: 10_000,
		throwOnError: false,
		enabled,
		queryFn: async (context) => {
			const { data } = await instanceClient.post<StatusResponse>('/', {
				operation: 'get_status',
			}, repeatReadTimeout(context));
			return data;
		},
	});
}

export function getSystemStatusById(
	statusResponse: StatusResponse | undefined,
	id: SystemStatus['id'],
): SystemStatus['status'] | undefined {
	const systemStatus = statusResponse?.systemStatus?.find(s => s.id === id);
	return systemStatus?.status;
}
