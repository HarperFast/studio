import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { pluralize } from '@/lib/pluralize';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import {
	matchMutation,
	matchQuery,
	type QueryClient,
	type QueryFilters,
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { searchByIdInvalidationKey } from './getSearchById';
import { isMalformedHashes } from './incompleteWrite';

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

interface InvalidateTableRecordsData extends InstanceClientIdConfig {
	databaseName: string;
	tableName: string;
	ids: unknown[];
	refresh: boolean;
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

/**
 * A skipped record isn't a failure: Harper skips one it holds no cached copy of (or, for a refresh, no record at all),
 * so its next read (other than an Only If Cached one) reaches the source anyway. Harper reports every requested id in exactly one list, so an answer that
 * accounts for a different number can't be trusted.
 */
export function describeInvalidateResult(
	data: InvalidateTableRecordsResponse | undefined,
	recordCount: number,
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
	if (
		!Array.isArray(done)
		|| isMalformedHashes(data?.skipped_hashes)
		|| (refresh && isMalformedHashes(data?.failed_hashes))
	) {
		return unreadable;
	}
	const skipped = data?.skipped_hashes?.length ?? 0;
	const failed = refresh ? data?.failed_hashes?.length ?? 0 : 0;
	if (done.length + skipped + failed !== recordCount) {
		return unreadable;
	}
	const skippedNote = skipped === 0
		? ''
		: refresh
		? `${pluralize(skipped, 'record has', 'records have')} nothing stored to refresh.`
		: `${pluralize(skipped, 'record has', 'records have')} no cached copy to invalidate.`;
	if (failed > 0) {
		return {
			failed: true,
			title: `Not every record in ${tableLabel} was refreshed`,
			description: [
				`Harper refreshed ${done.length} of ${recordCount}. ${
					pluralize(failed, "record didn't", "records didn't")
				} finish reloading from the source; Harper's log has the reason.`,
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
	{ databaseName, tableName, ids, refresh, instanceClient }: InvalidateTableRecordsData,
) {
	const { data } = await instanceClient.post<InvalidateTableRecordsResponse>(
		'/',
		{
			operation: 'invalidate',
			database: databaseName,
			table: tableName,
			ids,
			refresh,
		},
		// Harper bounds a refresh by its own operations API timeout, which can outlast Studio's default.
		refresh ? { timeout: 0 } : undefined,
	);
	return data;
}

const INVALIDATE_MUTATION_KEY = ['invalidateTableRecords'] as const;

export function useInvalidateTableRecords() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: INVALIDATE_MUTATION_KEY,
		mutationFn: invalidateTableRecords,
		// Here, not in the caller's `mutate` callbacks, because those don't run once Browse unmounts, and a refresh can
		// run long enough for the user to leave.
		// Named with its database, each name quoted: the toast can land after Browse has moved to a same-named table
		// in another database, and a dot can be part of either name.
		onSuccess: (data, { ids, refresh, databaseName, tableName }) => {
			const { failed, title, description } = describeInvalidateResult(
				data,
				ids.length,
				refresh,
				`${JSON.stringify(databaseName)}.${JSON.stringify(tableName)}`,
			);
			if (failed) { toast.error(title, { description }); }
			else { toast.success(title, { description }); }
		},
		// After a failure too: a refresh that timed out may have stored some reloads. Awaited, so the request stays
		// pending until the refetched records are shown.
		onSettled: async (_data, _error, { entityId, databaseName, tableName }) => {
			const openRecord: QueryFilters = { queryKey: searchByIdInvalidationKey(entityId, databaseName, tableName) };
			const exactCount: QueryFilters = { queryKey: [entityId, databaseName, tableName, 'record_count'] };
			// An invalidation joins a lookup that has no data yet instead of repeating it, and that lookup's answer from
			// before the request would unlock the editor.
			await queryClient.cancelQueries(openRecord);
			// A closed editor's lookup isn't refetched, and a row reopened offline would offer its old copy for editing.
			queryClient.removeQueries({ ...openRecord, type: 'inactive' });
			// A running count may predate a record the request removed, and Harper finishes one the client abandons, so it
			// runs again once that one is done. Not awaited: an exact count can take far longer than the records it counts.
			void readsSettled(queryClient, exactCount).then(() =>
				queryClient.invalidateQueries(exactCount, { cancelRefetch: false })
			);
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: [entityId, databaseName, tableName],
					predicate: (query) => !matchQuery(exactCount, query),
				}),
				queryClient.invalidateQueries(openRecord),
			]);
			// A lookup paused offline lets the invalidation resolve without it.
			await readsSettled(queryClient, openRecord);
		},
	});
}

function readsSettled(queryClient: QueryClient, filters: QueryFilters): Promise<void> {
	const queryCache = queryClient.getQueryCache();
	const reading = () => queryCache.findAll(filters).some((query) => query.state.fetchStatus !== 'idle');
	if (!reading()) {
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		const unsubscribe = queryCache.subscribe(() => {
			if (!reading()) {
				unsubscribe();
				resolve();
			}
		});
	});
}

function namesTable(entityId: InstanceClientIdConfig['entityId'], databaseName: string, tableName: string) {
	return (mutation: { state: { variables: unknown } }) => {
		const variables = mutation.state.variables as InvalidateTableRecordsData | undefined;
		return variables?.entityId === entityId
			&& variables.databaseName === databaseName
			&& variables.tableName === tableName;
	};
}

/**
 * The ids each unfinished invalidation or refresh of one table names, refetch included. From the mutation cache, not
 * the caller's observer, which follows only its latest request.
 */
export function useRecordsBeingInvalidated(
	entityId: InstanceClientIdConfig['entityId'],
	databaseName: string,
	tableName: string,
): unknown[][] {
	return useMutationState({
		filters: {
			mutationKey: INVALIDATE_MUTATION_KEY,
			status: 'pending',
			predicate: namesTable(entityId, databaseName, tableName),
		},
		select: (mutation) => (mutation.state.variables as InvalidateTableRecordsData).ids,
	});
}

/**
 * Calls `onSettled` as each invalidation or refresh of one table settles, refetch included. From the mutation cache for
 * the same reason as `useRecordsBeingInvalidated`: a caller's `mutate` callbacks are dropped once its observer moves on
 * to another request.
 */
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
