import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { queryOptions } from '@tanstack/react-query';

/**
 * The first Harper whose `cluster_status` reports `shards` and `nodesOwningNoSlots` (harper-pro#1319). An earlier one
 * leaves both out, which reads exactly like "no map is installed", so Studio doesn't ask it.
 */
export const SHARD_OWNERS_MIN_VERSION = '5.4.0-beta.4';

export function reportsShardOwners(version: string | undefined): boolean {
	return !!version && wasAReleasedBeforeB(SHARD_OWNERS_MIN_VERSION, version);
}

export interface ShardOwnership {
	shard: number;
	slots: number;
	owners: string[];
}

/**
 * One entry of `cluster_status.sharding` (harper-pro `replication/residencyTopology.ts` `residencyStatus()`).
 *
 * `map.kind`: `none` when no map is installed, so there are no owners. `unavailable` when a map is installed but the
 * report carries no readable owners: a responder older than harper-pro#1319, or one whose summary failed, which its
 * `errors` then say.
 */
export interface DatabaseSharding {
	database: string;
	state: string;
	errors: string[];
	recovery?: { phase: string; reason?: string };
	waitingOrigins: { origin: string; missingSource?: string }[];
	map:
		| { kind: 'none' }
		| { kind: 'unavailable'; version?: number }
		| { kind: 'installed'; version?: number; shards: ShardOwnership[]; nodesOwningNoSlots: string[] };
}

export interface ShardingReport {
	/** `node_name`: every list here is that one node's view. */
	nodeName: string | null;
	/** The databases `sharding` names, by name. */
	databases: DatabaseSharding[];
}

const NO_MAP_ERROR = 'no shard map is installed';

/**
 * Open-source Harper registers no `cluster_status`, and harper-pro registers it with no permission entry, so Harper
 * refuses every role but a super user the same way (harper `utility/operation_authorization.ts` `verifyPerms`).
 */
const UNREGISTERED = /^Operation 'cluster_status' not found$/;

function isUnregistered(error: unknown): boolean {
	const response = (error as { response?: { status?: unknown; data?: { error?: unknown } } } | null)?.response;
	return response?.status === 400 && typeof response.data?.error === 'string'
		&& UNREGISTERED.test(response.data.error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function readShards(value: unknown): ShardOwnership[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const shards: ShardOwnership[] = [];
	for (const entry of value) {
		if (
			!isRecord(entry) || typeof entry.shard !== 'number' || typeof entry.slots !== 'number'
			|| !isStringArray(entry.owners)
		) {
			return undefined;
		}
		shards.push({ shard: entry.shard, slots: entry.slots, owners: entry.owners });
	}
	return shards;
}

function readMap(status: Record<string, unknown>, errors: string[]): DatabaseSharding['map'] {
	const version = typeof status.version === 'number' ? status.version : undefined;
	if (errors.includes(NO_MAP_ERROR) || (status.version == null && status.shards == null)) {
		return { kind: 'none' };
	}
	const shards = readShards(status.shards);
	if (!shards || !isStringArray(status.nodesOwningNoSlots)) {
		return { kind: 'unavailable', version };
	}
	return { kind: 'installed', version, shards, nodesOwningNoSlots: status.nodesOwningNoSlots };
}

function readDatabase(database: string, status: Record<string, unknown>): DatabaseSharding {
	const errors = strings(status.errors);
	const { recovery } = status;
	return {
		database,
		state: typeof status.state === 'string' && status.state ? status.state : 'unknown',
		errors,
		recovery: isRecord(recovery) && typeof recovery.phase === 'string'
			? { phase: recovery.phase, reason: typeof recovery.reason === 'string' ? recovery.reason : undefined }
			: undefined,
		waitingOrigins: Array.isArray(status.waitingOrigins)
			? status.waitingOrigins.flatMap((entry) =>
				isRecord(entry) && typeof entry.origin === 'string'
					? [{
						origin: entry.origin,
						missingSource: typeof entry.missingSource === 'string' ? entry.missingSource : undefined,
					}]
					: []
			)
			: [],
		map: readMap(status, errors),
	};
}

/** Reads `cluster_status` into what the card shows. The wire shape is untrusted: nothing here may throw on it. */
export function readSharding(response: unknown): ShardingReport {
	const { node_name: nodeName, sharding } = isRecord(response) ? response : {};
	return {
		nodeName: typeof nodeName === 'string' && nodeName ? nodeName : null,
		databases: isRecord(sharding)
			? Object.entries(sharding)
				.flatMap(([database, status]) => (isRecord(status) ? [readDatabase(database, status)] : []))
				.sort((a, b) => a.database.localeCompare(b.database))
			: [],
	};
}

/**
 * Who owns each shard, per `cluster_status`. Only the read report is cached, not the response, which also lists every
 * peer connection. `null` when this connection can't run `cluster_status`: a state of the instance, not a failure.
 * Its own key, apart from `getAnsweringNodeNameQueryOptions`, which turns every failure into `null`.
 */
export function getShardOwnershipQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: [entityId, 'cluster_status', 'sharding'] as const,
		staleTime: 60_000,
		retry: false,
		meta: { reportsOwnFailure: true },
		queryFn: async (): Promise<ShardingReport | null> => {
			try {
				const { data } = await instanceClient.post<unknown>('/', { operation: 'cluster_status' });
				return readSharding(data);
			} catch (error) {
				if (isUnregistered(error)) {
					return null;
				}
				throw error;
			}
		},
	});
}
