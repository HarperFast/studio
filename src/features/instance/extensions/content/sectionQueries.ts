import type { ExtensionDataSource } from '@/features/instance/extensions/dataSource';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query';

/** Everything read from one table, so a write refreshes its rows, its counts and its records together. */
export function tableQueryKey(dataSource: ExtensionDataSource, database: string, table: string) {
	return [dataSource.id, 'extension-table', database, table] as const;
}

/**
 * Reads what matches again: at once if it is on screen, else when next shown. A read still waiting for its
 * first answer is restarted, because React Query would count that answer as current, and Harper searches a
 * snapshot from when the read began (harper v5.4.6 resources/Table.ts:9407), without what changed since.
 */
export function readAgain(queryClient: QueryClient, filters: QueryFilters) {
	void queryClient.cancelQueries({
		...filters,
		predicate: (query) => query.state.data === undefined && (filters.predicate?.(query) ?? true),
	});
	return queryClient.invalidateQueries(filters);
}

/**
 * Reads what is shown of a table again after a write, resolving once it is current. It doesn't wait for a
 * search (`meta.readsEveryRecord`), which can take minutes on a large table when the write is already done.
 */
export function rereadTable(queryClient: QueryClient, tableKey: ReturnType<typeof tableQueryKey>) {
	const isSearch = (query: Query) => query.meta?.readsEveryRecord === true;
	void readAgain(queryClient, { queryKey: tableKey, predicate: isSearch });
	return readAgain(queryClient, { queryKey: tableKey, predicate: (query) => !isSearch(query) });
}

/**
 * `operation-data`: how a section with `refreshSeconds` reads again. React Query skips a timed read while
 * the page is hidden (`refetchIntervalInBackground` is off) and reads at once when it is shown again if the
 * last read is older than the interval. A 403 stops the timer and a 400 or 5xx slows it
 * (`pollUnlessForbidden`), and a read failing on every tick would toast on every tick, so the section shows
 * its failures itself.
 */
export function refreshOptions(refreshSeconds: number | undefined) {
	if (refreshSeconds === undefined) {
		return {};
	}
	const interval = refreshSeconds * 1000;
	return {
		refetchInterval: pollUnlessForbidden(interval),
		refetchIntervalInBackground: false,
		staleTime: interval,
		retry: retryUnlessRejected(),
		meta: { reportsOwnFailure: true },
	};
}
