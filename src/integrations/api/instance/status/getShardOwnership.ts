import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { queryOptions } from '@tanstack/react-query';

/**
 * The first Harper whose `cluster_status` reports `shards` and `nodesOwningNoSlots` (harper-pro#1319). An earlier one
 * leaves both out, so the card would never have owners to show.
 */
const SHARD_OWNERS_MIN_VERSION = '5.4.0-beta.4';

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

interface ShardingReport {
	/** `node_name`: every list here is that one node's view. */
	nodeName: string | null;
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

function isText(value: unknown): value is string {
	return typeof value === 'string' && value.trim() !== '';
}

function isTextArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(isText);
}

function texts(value: unknown): string[] {
	return Array.isArray(value) ? value.filter(isText) : [];
}

function readShards(value: unknown): ShardOwnership[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const shards: ShardOwnership[] = [];
	for (const entry of value) {
		if (
			!isRecord(entry) || typeof entry.shard !== 'number' || typeof entry.slots !== 'number'
			|| !isTextArray(entry.owners)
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
	if (!shards || !isTextArray(status.nodesOwningNoSlots)) {
		return { kind: 'unavailable', version };
	}
	return { kind: 'installed', version, shards, nodesOwningNoSlots: status.nodesOwningNoSlots };
}

function readDatabase(database: string, status: Record<string, unknown>): DatabaseSharding {
	const errors = texts(status.errors);
	const { recovery } = status;
	return {
		database,
		state: isText(status.state) ? status.state : 'unknown',
		errors,
		recovery: isRecord(recovery) && isText(recovery.phase)
			? { phase: recovery.phase, reason: isText(recovery.reason) ? recovery.reason : undefined }
			: undefined,
		waitingOrigins: Array.isArray(status.waitingOrigins)
			? status.waitingOrigins.flatMap((entry) =>
				isRecord(entry) && isText(entry.origin)
					? [{
						origin: entry.origin,
						missingSource: isText(entry.missingSource) ? entry.missingSource : undefined,
					}]
					: []
			)
			: [],
		map: readMap(status, errors),
	};
}

/** The wire shape is untrusted: nothing here may throw on it. */
export function readSharding(response: unknown): ShardingReport {
	const { node_name: nodeName, sharding } = isRecord(response) ? response : {};
	return {
		nodeName: isText(nodeName) ? nodeName : null,
		databases: isRecord(sharding)
			? Object.entries(sharding)
				.flatMap(([database, status]) => (isRecord(status) ? [readDatabase(database, status)] : []))
				.sort((a, b) => a.database.localeCompare(b.database))
			: [],
	};
}

/**
 * Only the read report is cached, not the response, which also lists every peer connection. `null` when this
 * connection can't run `cluster_status`: a state of the instance, not a failure. Not shared with
 * `getAnsweringNodeNameQueryOptions`, whose query function turns every failure into `null`.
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
