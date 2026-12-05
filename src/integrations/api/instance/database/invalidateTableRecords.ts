/**
 * Harper's `invalidate` operation (HarperFast/harper#5296): marks cached records of a caching table stale, or with
 * `refresh` reloads them from the table's source. Harper refuses it with a 400 for a table without a source.
 */
import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { pluralize } from '@/lib/pluralize';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { useMutation } from '@tanstack/react-query';
import { isMalformedHashes } from './incompleteWrite';

/**
 * The earliest prerelease of the release that adds the operation. Unlike `put`, accepting a prerelease cut before it
 * merged can't hide a failure: an older Harper doesn't know the operation name and refuses the request.
 */
const INVALIDATE_OPERATION_MIN_VERSION = '5.5.0-alpha.1';

export function supportsInvalidate(version: string | undefined): boolean {
	return !!version && wasAReleasedBeforeB(INVALIDATE_OPERATION_MIN_VERSION, version);
}

/**
 * Whether to offer invalidation, once the version has been read. A version Harper won't tell still offers it, since
 * `registration_info` is denied to exactly the allowlisted roles an `invalidate` grant is written for.
 */
export function offersInvalidate(version: string | undefined, versionSettled: boolean): boolean {
	return versionSettled && (version === undefined || supportsInvalidate(version));
}

interface InvalidateTableRecordsData extends InstanceClientConfig {
	databaseName: string;
	tableName: string;
	ids: unknown[];
	refresh: boolean;
}

export interface InvalidateTableRecordsResponse {
	message?: string;
	invalidated_hashes?: unknown[];
	refreshed_hashes?: unknown[];
	skipped_hashes?: unknown[];
	failed_hashes?: unknown[];
}

export interface InvalidateResult {
	/** Some record was not invalidated or refreshed as asked, or the answer can't tell. */
	failed: boolean;
	title: string;
	description?: string;
}

/**
 * What to tell the user about an answered invalidation. A skipped record isn't a failure: Harper skips one it holds no
 * cached copy of (or, for a refresh, no record at all), so its next read reaches the source anyway. A refresh that
 * fails keeps serving the cached copy, which the user asked to replace, so that one is.
 */
export function describeInvalidateResult(
	data: InvalidateTableRecordsResponse | undefined,
	recordCount: number,
	refresh: boolean,
): InvalidateResult {
	const done = refresh ? data?.refreshed_hashes : data?.invalidated_hashes;
	const verb = refresh ? 'refreshed' : 'invalidated';
	if (
		!Array.isArray(done)
		|| isMalformedHashes(data?.skipped_hashes)
		|| (refresh && isMalformedHashes(data?.failed_hashes))
	) {
		return {
			failed: true,
			title: `The records may not have been ${verb}`,
			description: `Harper's response didn't report which records it ${verb}.`,
		};
	}
	const skipped = data?.skipped_hashes?.length ?? 0;
	const failed = refresh ? data?.failed_hashes?.length ?? 0 : 0;
	const skippedNote = skipped === 0
		? ''
		: refresh
		? `${pluralize(skipped, 'record has', 'records have')} nothing stored to refresh.`
		: `${pluralize(skipped, 'record has', 'records have')} no cached copy to invalidate.`;
	if (failed > 0) {
		return {
			failed: true,
			title: "The records weren't all refreshed",
			description: [
				`Harper refreshed ${done.length} of ${recordCount}. ${
					pluralize(failed, 'record', 'records')
				} couldn't be reloaded from the source and keep their cached copy; Harper's log has the reason.`,
				skippedNote,
			].filter(Boolean).join(' '),
		};
	}
	return {
		failed: false,
		title: `${pluralize(done.length, 'record', 'records')} ${verb}`,
		description: skippedNote || undefined,
	};
}

export async function invalidateTableRecords(
	{ databaseName, tableName, ids, refresh, instanceClient }: InvalidateTableRecordsData,
) {
	const { data } = await instanceClient.post<InvalidateTableRecordsResponse>('/', {
		operation: 'invalidate',
		database: databaseName,
		table: tableName,
		ids,
		refresh,
	});
	return data;
}

export function useInvalidateTableRecords() {
	return useMutation({
		mutationFn: invalidateTableRecords,
	});
}
