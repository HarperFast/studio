import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { keyIdentity } from '@/lib/keyIdentity';
import { queryOptions } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { postOperation, type RecordEncoding } from './recordEncoding';

interface SearchByIdParams extends InstanceClientIdConfig {
	enabled: boolean;
	databaseName: string;
	tableName: string;
	ids: unknown[] | null;
	encoding?: RecordEncoding;
	/** Needed to open a record keyed by a BigInt, which search_by_id refuses. */
	primaryKey?: string;
}

/**
 * The key prefix that invalidates every open-record query for this table.
 *
 * Exported so callers can't hand-build it: `DatabaseTableView`'s table-wide refresher keys on
 * `[entityId, databaseName, tableName]`, which silently does NOT match the key below — `'search_by_id'`
 * sits where that prefix expects the database name, so partial matching fails and a write left the row
 * editor's cached record intact. `searchByIdInvalidationKey` is asserted against the real query key in
 * this module's tests, so the two can't drift apart again.
 */
export function searchByIdInvalidationKey(entityId: string | undefined, databaseName: string, tableName: string) {
	return [entityId, 'search_by_id', databaseName, tableName] as const;
}

export function searchById(
	instanceClient: AxiosInstance,
	{ databaseName, tableName, ids, encoding = 'json' }: {
		databaseName: string;
		tableName: string;
		ids: unknown[] | null;
		encoding?: RecordEncoding;
	},
	options?: { timeout?: number; skipGatewayRetry?: boolean },
) {
	return postOperation<Record<string, unknown>[]>(
		instanceClient,
		{
			get_attributes: ['*'],
			ids,
			noCacheStore: true,
			// Fetch the actual record, not just a cached copy. Opening a row to view/edit it is a
			// deliberate lookup of one record, so `onlyIfCached: true` is wrong here -- on a cache
			// miss the server answers `{message: "Entry is not cached"}`, which the modal then renders
			// as the "record". With this off, a key that resolves to nothing returns an empty result
			// the caller can surface cleanly (see #1199).
			onlyIfCached: false,
			operation: 'search_by_id',
			database: databaseName,
			table: tableName,
		},
		encoding,
		options,
	);
}

/**
 * Opens one record by a BigInt key: Harper's search_by_id answers 400 for one (`'hash_values' must be
 * strings or numbers`), and search_by_conditions matches it. A condition is a search, so anything but the
 * one record carrying exactly this key fails rather than opening in its place.
 */
export async function searchByBigIntKey(
	instanceClient: AxiosInstance,
	{ databaseName, tableName, primaryKey, key }: {
		databaseName: string;
		tableName: string;
		primaryKey: string;
		key: bigint;
	},
	options?: { timeout?: number; skipGatewayRetry?: boolean },
) {
	const response = await postOperation<unknown>(
		instanceClient,
		{
			operation: 'search_by_conditions',
			database: databaseName,
			table: tableName,
			get_attributes: ['*'],
			conditions: [{ search_attribute: primaryKey, search_type: 'equals', search_value: key }],
			limit: 2,
			onlyIfCached: false,
			noCacheStore: true,
		},
		'cbor',
		options,
	);
	const records = response.data;
	if (!Array.isArray(records)) {
		return { ...response, data: records as Record<string, unknown>[] };
	}
	const expected = keyIdentity(key);
	const matched = records.filter((record): record is Record<string, unknown> =>
		typeof record === 'object' && record !== null
		&& keyIdentity((record as Record<string, unknown>)[primaryKey]) === expected
	);
	if (matched.length !== records.length || matched.length > 1) {
		throw new Error(
			`Searching by this ${primaryKey} didn't find exactly this one record, so nothing is opened in its place.`,
		);
	}
	return { ...response, data: matched };
}

export function getSearchByIdOptions(
	{ enabled, entityId, instanceClient, databaseName, tableName, ids, encoding = 'json', primaryKey }: SearchByIdParams,
) {
	// A record whose declared primary key has no value surfaces here as `null`/`undefined`. Sending
	// it would JSON-serialize to `[null]`, which Harper rejects with a 500 ('hash_values' must be
	// strings or numbers) -- see #1199. Drop those so we never look a record up by a null key; the
	// caller (DatabaseTableView) detects the missing key up front and shows the row read-only instead.
	const validIds = ids?.filter((id) => id != null) ?? null;
	const bigIntKey = validIds?.length === 1 && typeof validIds[0] === 'bigint' ? validIds[0] : undefined;
	return queryOptions({
		// The encoding is part of the key: the editor must never diff a CBOR edit against a JSON-decoded record.
		queryKey: [
			entityId,
			'search_by_id',
			databaseName,
			tableName,
			validIds?.map(keyIdentity) ?? null,
			encoding,
		] as const,
		queryFn: () =>
			bigIntKey === undefined
				? searchById(instanceClient, { databaseName, tableName, ids: validIds, encoding })
				: searchByBigIntKey(instanceClient, { databaseName, tableName, primaryKey: primaryKey!, key: bigIntKey }),
		enabled: enabled && !!validIds?.length && (bigIntKey === undefined || (encoding === 'cbor' && !!primaryKey)),
		retry: false,
	});
}
