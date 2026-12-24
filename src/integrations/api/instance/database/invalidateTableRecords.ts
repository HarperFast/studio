import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { containsBigInt, keyIdentity } from '@/lib/keyIdentity';
import { pluralize } from '@/lib/pluralize';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { errorHandler } from '@/react-query/queryClient';
import {
	matchMutation,
	matchQuery,
	type Query,
	type QueryClient,
	type QueryFilters,
	type QueryKey,
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { isReparsedOperand, isSearchGroup, type SearchCondition, type SearchFilter } from './getSearchByConditions';
import { searchByIdInvalidationKey } from './getSearchById';
import { isMalformedHashes } from './incompleteWrite';
import { namesTable } from './namesTable';
import { postOperation, type RecordEncoding } from './recordEncoding';

const INVALIDATE_OPERATION_MIN_VERSION = '5.5.0-alpha.1';

export function supportsInvalidate(version: string | undefined): boolean {
	return !!version && wasAReleasedBeforeB(INVALIDATE_OPERATION_MIN_VERSION, version);
}

/**
 * A version Harper won't tell still offers it, since `registration_info` is denied to exactly the allowlisted roles an
 * `invalidate` grant is written for.
 */
export function offersInvalidate(version: string | undefined, versionSettled: boolean): boolean {
	return versionSettled && (version === undefined || supportsInvalidate(version));
}

export interface InvalidateCondition {
	attribute: string;
	comparator: string;
	value: unknown;
}

export interface InvalidateGroup {
	operator: 'and' | 'or';
	conditions: InvalidateFilter[];
}

export type InvalidateFilter = InvalidateCondition | InvalidateGroup;

export function invalidateFilterLeaves(filters: readonly InvalidateFilter[]): InvalidateCondition[] {
	return filters.flatMap((filter) => 'conditions' in filter ? invalidateFilterLeaves(filter.conditions) : [filter]);
}

type InvalidateTableRecordsData =
	& InstanceClientIdConfig
	& {
		databaseName: string;
		tableName: string;
		refresh: boolean;
		/** `cbor` carries a BigInt key; JSON, the default, can't. */
		encoding?: RecordEncoding;
	}
	& ({ ids: unknown[]; conditions?: never } | { conditions: InvalidateFilter[]; ids?: never });

const INVALIDATE_COMPARATORS: Record<SearchCondition['search_type'], string> = {
	between: 'between',
	contains: 'contains',
	ends_with: 'ends_with',
	eq: 'equals',
	equals: 'equals',
	greater_than: 'greater_than',
	greater_than_equal: 'greater_than_equal',
	less_than: 'less_than',
	less_than_equal: 'less_than_equal',
	ne: 'not_equal',
	not_equal: 'not_equal',
	starts_with: 'starts_with',
};

/**
 * A filter as `invalidate` takes it, or undefined when Harper would refuse it or it can't be sent as typed:
 * `invalidate` tests only a table's own stored attributes, so not a relationship path or a computed attribute. A number
 * past `Number.MAX_SAFE_INTEGER` was rounded to a neighbour (a BigInt is exact), one the filter parsed from text such as `0x10` is not the
 * one typed, and JSON sends -0 as 0 and one that isn't finite as null.
 */
export function invalidateConditionsFor(
	conditions: readonly SearchFilter[],
	isStoredAttribute: (attribute: string) => boolean,
): InvalidateFilter[] | undefined {
	const translated: InvalidateFilter[] = [];
	for (const condition of conditions) {
		if (isSearchGroup(condition)) {
			const group = invalidateConditionsFor(condition.conditions, isStoredAttribute);
			// Harper refuses an `or` of one condition.
			if (!group || (condition.operator === 'or' && group.length < 2)) {
				return undefined;
			}
			translated.push({ operator: condition.operator, conditions: group });
			continue;
		}
		const { search_attribute, search_type, search_value } = condition;
		const comparator = Object.hasOwn(INVALIDATE_COMPARATORS, search_type)
			? INVALIDATE_COMPARATORS[search_type]
			: undefined;
		if (
			typeof search_attribute !== 'string'
			|| !comparator
			|| !isStoredAttribute(search_attribute)
			|| !isExactOperand(search_value)
			|| isReparsedOperand(condition)
		) {
			return undefined;
		}
		translated.push({ attribute: search_attribute, comparator, value: search_value });
	}
	return translated.length ? translated : undefined;
}

function isExactOperand(value: unknown): boolean {
	return Array.isArray(value)
		? value.every(isExactOperand)
		: typeof value !== 'number' || (Math.abs(value) <= Number.MAX_SAFE_INTEGER && !Object.is(value, -0));
}

interface InvalidateTableRecordsResponse {
	message?: string;
	invalidated_hashes?: unknown[];
	refreshed_hashes?: unknown[];
	skipped_hashes?: unknown[];
	failed_hashes?: unknown[];
}

interface InvalidateResult {
	failed: boolean;
	title: string;
	description?: string;
}

export function describeInvalidateResult(
	data: InvalidateTableRecordsResponse | undefined,
	recordCount: number | undefined,
	refresh: boolean,
	tableLabel: string,
): InvalidateResult {
	const done = refresh ? data?.refreshed_hashes : data?.invalidated_hashes;
	const verb = refresh ? 'refreshed' : 'invalidated';
	const unreadable = {
		failed: true,
		title: `The records in ${tableLabel} may not have been ${verb}`,
		description: `Harper's response didn't report which records it ${verb}.`,
	};
	if (!Array.isArray(done) || isMalformedHashes(data?.skipped_hashes) || isMalformedHashes(data?.failed_hashes)) {
		return unreadable;
	}
	const skipped = data?.skipped_hashes?.length ?? 0;
	const failed = data?.failed_hashes?.length ?? 0;
	const total = done.length + skipped + failed;
	if (recordCount !== undefined && total !== recordCount) {
		return unreadable;
	}
	if (total === 0) {
		return { failed: false, title: `No cached record in ${tableLabel} matches the filter` };
	}
	const skippedNote = skipped === 0
		? ''
		: refresh
		? `${pluralize(skipped, 'record has', 'records have')} nothing stored to refresh.`
		: `${pluralize(skipped, 'record has', 'records have')} no cached copy to invalidate.`;
	if (failed > 0) {
		return {
			failed: true,
			title: `Not every record in ${tableLabel} was ${verb}`,
			description: [
				refresh
					? `Harper refreshed ${done.length} of ${total}. ${
						pluralize(failed, "record didn't", "records didn't")
					} finish reloading from the source; Harper's log has the reason.`
					: `Harper invalidated ${done.length} of ${total}. ${
						pluralize(failed, 'record was', 'records were')
					} left as they were, because a batch failed or the request ran out of time; Harper's log has the reason.`,
				skippedNote,
			].filter(Boolean).join(' '),
		};
	}
	return {
		failed: false,
		title: `${pluralize(done.length, 'record', 'records')} ${verb} in ${tableLabel}`,
		description: skippedNote || undefined,
	};
}

export async function invalidateTableRecords(
	{ databaseName, tableName, ids, conditions, refresh, instanceClient, encoding = 'json' }: InvalidateTableRecordsData,
) {
	const body = {
		operation: 'invalidate',
		database: databaseName,
		table: tableName,
		...(conditions ? { conditions, operator: 'and' } : { ids }),
		refresh,
	};
	// Harper bounds a refresh, and a selection by conditions, by its own operations API timeout, which can outlast
	// Studio's default; this bound only ends a wait on a dead connection.
	const options = refresh || conditions ? { timeout: REFRESH_TIMEOUT_MS } : undefined;
	if (encoding === 'cbor') {
		return (await postOperation<InvalidateTableRecordsResponse>(instanceClient, body, 'cbor', options)).data;
	}
	if (ids?.some(containsBigInt) || (conditions && invalidateFilterLeaves(conditions).some(holdsBigIntValue))) {
		throw new Error(
			'The request holds a BigInt, which this connection can only send as JSON, so no record was invalidated.',
		);
	}
	const { data } = await instanceClient.post<InvalidateTableRecordsResponse>('/', body, options);
	return data;
}

function holdsBigIntValue({ value }: InvalidateCondition): boolean {
	return containsBigInt(value);
}

const REFRESH_TIMEOUT_MS = 300_000;

const INVALIDATE_MUTATION_KEY = ['invalidateTableRecords'] as const;

export function useInvalidateTableRecords() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: INVALIDATE_MUTATION_KEY,
		mutationFn: invalidateTableRecords,
		// Its toasts are here, not in the caller's `mutate` callbacks, because those don't run once Browse unmounts, and a
		// refresh can run long enough for the user to leave. Each names the database and table, quoted: it can land after
		// Browse has moved to a same-named table in another database, and a dot can be part of either name.
		meta: { skipGlobalErrorToast: true },
		onSuccess: (data, { ids, refresh, databaseName, tableName }) => {
			const { failed, title, description } = describeInvalidateResult(
				data,
				ids?.length,
				refresh,
				tableLabel(databaseName, tableName),
			);
			if (failed) { toast.error(title, { description }); }
			else { toast.success(title, { description }); }
		},
		onError: (error, { refresh, databaseName, tableName }) =>
			errorHandler(
				error,
				`${refresh ? 'Refresh from Source' : 'Invalidate Cache'} on ${tableLabel(databaseName, tableName)}`,
			),
		// After a failure too: a refresh that timed out may have stored some reloads. Awaited only for the open records, so
		// one the request may reach opens read-only until its own lookup is read again; a table read waits as long as
		// Harper takes, which for a filtered read has no limit.
		onSettled: async (_data, error, { entityId, databaseName, tableName, ids }) => {
			if (isUnansweredWrite(error)) { holdUnconfirmedRecords(queryClient, entityId, databaseName, tableName, ids); }
			const requested = ids && new Set(ids.map(keyIdentity));
			const openRecord: QueryFilters = {
				queryKey: searchByIdInvalidationKey(entityId, databaseName, tableName),
				// A request by ids changes only the records it names.
				predicate: requested && ((query) => looksUpAny(query.queryKey, requested)),
			};
			// An invalidation joins a lookup that has no data yet instead of repeating it, and that lookup's answer from
			// before the request would unlock the editor.
			await queryClient.cancelQueries(openRecord);
			// A closed editor's lookup isn't refetched, and a row reopened offline would offer its old copy for editing.
			queryClient.removeQueries({ ...openRecord, type: 'inactive' });
			// An exact count is a full scan the user asked for once, so it goes back to the estimate instead of running
			// again, its running scan cancelled: Browse turns it off, and the next "Get exact count" starts one.
			const countKey = [entityId, databaseName, tableName, 'record_count'];
			for (const count of queryClient.getQueryCache().findAll({ queryKey: countKey })) {
				count.reset();
			}
			const tableReads = queryClient.getQueryCache().findAll({
				queryKey: [entityId, databaseName, tableName],
				predicate: (query) => !matchQuery({ queryKey: countKey }, query),
			});
			for (const query of tableReads) {
				void readAgainAfterRunningRead(queryClient, query);
			}
			const lookupsRead = queryClient.invalidateQueries(openRecord);
			await Promise.all(
				queryClient.getQueryCache().findAll(openRecord).filter((query) => query.isActive()).map(async (query) => {
					await whileShown(queryClient, query, lookupsRead.then(() => readSettled(query)));
					if (!query.isActive()) { queryClient.removeQueries({ queryKey: query.queryKey, exact: true }); }
				}),
			);
		},
	});
}

function looksUpAny(lookupKey: QueryKey, requested: Set<string>): boolean {
	const lookupIds = lookupKey[lookupKey.length - 1];
	return Array.isArray(lookupIds) && lookupIds.some((id) => requested.has(id));
}

function tableLabel(databaseName: string, tableName: string): string {
	return `${JSON.stringify(databaseName)}.${JSON.stringify(tableName)}`;
}

// A table read isn't cancelled, since Harper finishes a read the client abandons, and one that began before the request
// may answer with what it replaced, so it is sent again once its running read has finished.
async function readAgainAfterRunningRead(queryClient: QueryClient, query: Query): Promise<void> {
	await readSettled(query);
	// one removed meanwhile was replaced by a read that began after the request
	if (queryClient.getQueryCache().get(query.queryHash) !== query) { return; }
	await queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
}

// invalidateQueries() resolves without waiting for a read paused offline, and this waits for it too.
function readSettled(query: Query): Promise<unknown> {
	return query.state.fetchStatus === 'idle' ? Promise.resolve() : Promise.resolve(query.promise).catch(() => {});
}

function whileShown(queryClient: QueryClient, query: Query, read: Promise<unknown>): Promise<void> {
	return new Promise((resolve) => {
		const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
			if (event.query === query && !query.isActive()) {
				unsubscribe();
				resolve();
			}
		});
		const settle = () => {
			unsubscribe();
			resolve();
		};
		void read.then(settle, settle);
	});
}

/** The ids of each unfinished request on this table, refetch included; undefined for one by conditions. */
export function useRecordsBeingInvalidated(
	entityId: InstanceClientIdConfig['entityId'],
	databaseName: string,
	tableName: string,
): (unknown[] | undefined)[] {
	return useMutationState({
		filters: {
			mutationKey: INVALIDATE_MUTATION_KEY,
			status: 'pending',
			predicate: namesTable(entityId, databaseName, tableName),
		},
		select: (mutation) => (mutation.state.variables as InvalidateTableRecordsData).ids,
	});
}

/** Calls `onSettled` for every request on this table, not only the one the caller's observer follows. */
export function useInvalidationSettled(
	entityId: InstanceClientIdConfig['entityId'],
	databaseName: string,
	tableName: string,
	onSettled: () => void,
) {
	const queryClient = useQueryClient();
	useEffect(() => {
		const filters = { mutationKey: INVALIDATE_MUTATION_KEY, predicate: namesTable(entityId, databaseName, tableName) };
		return queryClient.getMutationCache().subscribe((event) => {
			if (
				event.type === 'updated'
				&& (event.action.type === 'success' || event.action.type === 'error')
				&& matchMutation(filters, event.mutation)
			) {
				onSettled();
			}
		});
	}, [queryClient, entityId, databaseName, tableName, onSettled]);
}

/** The records a request Harper didn't answer may have reached, on one table. */
export interface UnconfirmedRecords {
	/** Bumped by each unanswered request, so a reread that began before one releases nothing. */
	generation: number;
	/** A request by conditions may have reached any record. */
	everyRecord: boolean;
	keys: ReadonlySet<string>;
	readAgain: ReadonlySet<string>;
}

const NO_UNCONFIRMED_RECORDS: UnconfirmedRecords = {
	generation: 0,
	everyRecord: false,
	keys: new Set(),
	readAgain: new Set(),
};

// Shared by every table, so a reread begun before a hold was retired never matches the next one.
let lastGeneration = 0;

function unconfirmedRecordsKey(entityId: InstanceClientIdConfig['entityId'], databaseName: string, tableName: string) {
	return [entityId, { hold: 'unconfirmed_records' }, databaseName, tableName] as const;
}

/** Kept in the cache, not a view: the request may still be running after the view that sent it is gone. */
export function holdUnconfirmedRecords(
	queryClient: QueryClient,
	entityId: InstanceClientIdConfig['entityId'],
	databaseName: string,
	tableName: string,
	ids: unknown[] | undefined,
) {
	const queryKey = unconfirmedRecordsKey(entityId, databaseName, tableName);
	// Built with its own gcTime rather than through a per-table default, which would outlive the hold.
	queryClient.getQueryCache().build(queryClient, { queryKey, gcTime: Infinity });
	queryClient.setQueryData<UnconfirmedRecords>(queryKey, (current = NO_UNCONFIRMED_RECORDS) => {
		const keys = ids?.map(keyIdentity);
		return {
			generation: ++lastGeneration,
			everyRecord: current.everyRecord || !keys,
			keys: keys ? new Set([...current.keys, ...keys]) : current.keys,
			readAgain: new Set(keys ? [...current.readAgain].filter((key) => !keys.includes(key)) : []),
		};
	});
}

/** Releases a record read again after the request of `generation`, unless another unanswered one has settled since. */
export function releaseUnconfirmedRecord(
	queryClient: QueryClient,
	entityId: InstanceClientIdConfig['entityId'],
	databaseName: string,
	tableName: string,
	keyText: string,
	generation: number,
) {
	const queryKey = unconfirmedRecordsKey(entityId, databaseName, tableName);
	const released = queryClient.setQueryData<UnconfirmedRecords>(
		queryKey,
		(current) =>
			current?.generation === generation
				? { ...current, readAgain: new Set([...current.readAgain, keyText]) }
				: current,
	);
	if (released && !released.everyRecord && [...released.keys].every((key) => released.readAgain.has(key))) {
		queryClient.removeQueries({ queryKey, exact: true });
	}
}

export function useUnconfirmedRecords(
	entityId: InstanceClientIdConfig['entityId'],
	databaseName: string,
	tableName: string,
): UnconfirmedRecords {
	const queryClient = useQueryClient();
	const queryKey = useMemo(
		() => unconfirmedRecordsKey(entityId, databaseName, tableName),
		[entityId, databaseName, tableName],
	);
	const subscribe = useCallback(
		(onChange: () => void) =>
			queryClient.getQueryCache().subscribe((event) => {
				if (matchQuery({ queryKey, exact: true }, event.query)) { onChange(); }
			}),
		[queryClient, queryKey],
	);
	return useSyncExternalStore(
		subscribe,
		() => queryClient.getQueryData<UnconfirmedRecords>(queryKey) ?? NO_UNCONFIRMED_RECORDS,
	);
}
