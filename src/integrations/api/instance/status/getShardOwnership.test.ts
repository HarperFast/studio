import { QueryClient } from '@tanstack/react-query';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { describe, expect, it } from 'vitest';
import { getShardOwnershipQueryOptions, readSharding, reportsShardOwners } from './getShardOwnership';

function refusal(status: number, error: string) {
	const config = { headers: new AxiosHeaders(), method: 'post' } as InternalAxiosRequestConfig;
	return new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data: { error },
	});
}

function fetchShardOwnership(post: () => Promise<unknown>) {
	return new QueryClient().fetchQuery(
		getShardOwnershipQueryOptions({ entityId: 'clu-1' as never, instanceClient: { post } as never }),
	);
}

const ORDERS = {
	version: 3,
	digest: 'abc',
	state: 'available',
	blocked: false,
	errors: [],
	shards: [
		{ shard: 0, slots: 512, owners: ['node-a', 'node-b'] },
		{ shard: 1, slots: 512, owners: [] },
	],
	nodesOwningNoSlots: ['node-c'],
};

describe('reportsShardOwners', () => {
	it.each([
		['5.4.0-beta.4', true],
		['5.4.0', true],
		['5.4.6', true],
		['5.5.0-alpha.1', true],
		['5.4.0-beta.3', false],
		['5.3.9', false],
		['', false],
		[undefined, false],
	])('%s → %s', (version, expected) => {
		expect(reportsShardOwners(version)).toBe(expected);
	});
});

describe('getShardOwnershipQueryOptions', () => {
	it('caches the read report, not the whole response', async () => {
		const report = await fetchShardOwnership(async () => ({
			data: {
				node_name: 'node-a',
				connections: [{ name: 'node-b', database_sockets: [] }],
				sharding: { orders: ORDERS },
			},
		}));
		expect(report).toEqual(readSharding({ node_name: 'node-a', sharding: { orders: ORDERS } }));
		expect(report).not.toHaveProperty('connections');
	});

	it('reads Harper refusing an unregistered operation as null, not a failure', async () => {
		await expect(fetchShardOwnership(async () => {
			throw refusal(400, "Operation 'cluster_status' not found");
		})).resolves.toBeNull();
	});

	it.each([
		['another 400', refusal(400, 'Invalid request')],
		['a 500 with the same text', refusal(500, "Operation 'cluster_status' not found")],
		['a network failure', new AxiosError('Network Error', AxiosError.ERR_NETWORK)],
	])('rethrows %s', async (_label, error) => {
		await expect(fetchShardOwnership(async () => {
			throw error;
		})).rejects.toBe(error);
	});
});

describe('readSharding', () => {
	it('reads shards, owners, empty owners and nodes owning no slots from an installed map', () => {
		expect(readSharding({ node_name: 'node-a', sharding: { orders: ORDERS } })).toEqual({
			nodeName: 'node-a',
			databases: [{
				database: 'orders',
				state: 'available',
				errors: [],
				recovery: undefined,
				waitingOrigins: [],
				map: {
					kind: 'installed',
					version: 3,
					shards: [
						{ shard: 0, slots: 512, owners: ['node-a', 'node-b'] },
						{ shard: 1, slots: 512, owners: [] },
					],
					nodesOwningNoSlots: ['node-c'],
				},
			}],
		});
	});

	it('keeps map version 0 and an empty list of nodes owning no slots', () => {
		const report = readSharding({
			sharding: { orders: { ...ORDERS, version: 0, nodesOwningNoSlots: [] } },
		});
		expect(report.databases[0].map).toMatchObject({ kind: 'installed', version: 0, nodesOwningNoSlots: [] });
	});

	it('shows no owners when no map is installed', () => {
		const report = readSharding({
			node_name: 'node-a',
			shard: 0,
			sharding: {
				orders: {
					state: 'held',
					blocked: true,
					errors: ['replication.shards is required before a map is installed', 'no shard map is installed'],
				},
			},
		});
		expect(report.databases[0]).toMatchObject({
			state: 'held',
			errors: ['replication.shards is required before a map is installed', 'no shard map is installed'],
			map: { kind: 'none' },
		});
	});

	it('takes the no-map error over a contradictory shards list', () => {
		const report = readSharding({ sharding: { orders: { ...ORDERS, errors: ['no shard map is installed'] } } });
		expect(report.databases[0].map).toEqual({ kind: 'none' });
	});

	it('doesn’t read an installed map without owners as having none', () => {
		const withoutSummary = readSharding({
			sharding: { orders: { version: 2, digest: 'abc', state: 'held', errors: ['summary failed'] } },
		});
		expect(withoutSummary.databases[0].map).toEqual({ kind: 'unavailable', version: 2 });
	});

	it.each([
		['owners that are not names', { shards: [{ shard: 0, slots: 5, owners: ['node-a', 5] }] }],
		['an owner with an empty name', { shards: [{ shard: 0, slots: 5, owners: [''] }] }],
		['an owner with a blank name', { shards: [{ shard: 0, slots: 5, owners: [' '] }] }],
		['owners missing', { shards: [{ shard: 0, slots: 5 }] }],
		['a shard without a slot count', { shards: [{ shard: 0, slots: 'many', owners: [] }] }],
		['a shard that isn’t an object', { shards: [null] }],
		['nodes owning no slots missing', { nodesOwningNoSlots: undefined }],
	])('reads a map with %s as unavailable rather than dropping what it can’t read', (_label, patch) => {
		const report = readSharding({ sharding: { orders: { ...ORDERS, ...patch } } });
		expect(report.databases[0].map).toEqual({ kind: 'unavailable', version: 3 });
	});

	it('reads recovery and waiting origins', () => {
		const report = readSharding({
			sharding: {
				orders: {
					state: 'waiting',
					errors: [],
					recovery: { phase: 'waiting', reason: 'Waiting for sharding recovery evidence' },
					waitingOrigins: [{ origin: 'node-b', missingSource: 'a direct source' }, { origin: 'node-c' }, 'node-d'],
				},
			},
		});
		expect(report.databases[0]).toMatchObject({
			recovery: { phase: 'waiting', reason: 'Waiting for sharding recovery evidence' },
			waitingOrigins: [{ origin: 'node-b', missingSource: 'a direct source' }, {
				origin: 'node-c',
				missingSource: undefined,
			}],
		});
	});

	it('orders databases by name, and has none when sharding is empty, absent or not an object', () => {
		const report = readSharding({ sharding: { zeta: { state: 'available' }, alpha: { state: 'available' } } });
		expect(report.databases.map((database) => database.database)).toEqual(['alpha', 'zeta']);
		expect(readSharding({ node_name: 'node-a', sharding: {} })).toEqual({ nodeName: 'node-a', databases: [] });
		expect(readSharding({})).toEqual({ nodeName: null, databases: [] });
		expect(readSharding({ sharding: ['orders'] })).toEqual({ nodeName: null, databases: [] });
		expect(readSharding('not an object')).toEqual({ nodeName: null, databases: [] });
		expect(readSharding(null)).toEqual({ nodeName: null, databases: [] });
	});

	it('drops empty and blank strings, which would render as blank text', () => {
		const report = readSharding({
			node_name: ' ',
			sharding: {
				orders: {
					...ORDERS,
					state: '',
					errors: ['', ' ', 'real error'],
					recovery: { phase: '\t' },
					waitingOrigins: [{ origin: '' }, { origin: 'node-b', missingSource: ' ' }],
				},
			},
		});
		expect(report.nodeName).toBeNull();
		expect(report.databases[0]).toMatchObject({
			state: 'unknown',
			errors: ['real error'],
			recovery: undefined,
			waitingOrigins: [{ origin: 'node-b', missingSource: undefined }],
		});
	});

	it('drops values without the documented type rather than rendering them', () => {
		const report = readSharding({
			node_name: 7,
			sharding: {
				broken: 'not an object',
				orders: { ...ORDERS, state: 42, errors: ['real error', { nested: true }], recovery: { reason: 'no phase' } },
			},
		});
		expect(report.nodeName).toBeNull();
		expect(report.databases).toHaveLength(1);
		expect(report.databases[0]).toMatchObject({ state: 'unknown', errors: ['real error'], recovery: undefined });
	});
});
