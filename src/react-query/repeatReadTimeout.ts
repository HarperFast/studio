import type { QueryFunctionContext } from '@tanstack/react-query';

export const REPEAT_READ_TIMEOUT_MS = 15_000;

/**
 * Axios options for an instance read that repeats on a timer. The first load keeps the client's own limit, because a
 * person waits for it and a slow instance may still answer.
 *
 * Only for a read whose views keep showing the answer they have when a repeat fails.
 */
export function repeatReadTimeout({ client, queryKey }: Pick<QueryFunctionContext, 'client' | 'queryKey'>) {
	return client.getQueryData(queryKey) === undefined ? undefined : { timeout: REPEAT_READ_TIMEOUT_MS };
}
