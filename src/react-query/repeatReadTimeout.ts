import type { QueryFunctionContext } from '@tanstack/react-query';

export const REPEAT_READ_TIMEOUT_MS = 15_000;

/**
 * Axios options for an instance read that repeats on a timer. Once the query holds an answer, a repeat gives up after 15
 * seconds: the answer stays on screen and the timer asks again. The first load keeps the instance client's 60 seconds,
 * because a person is waiting for it and a slow instance may still answer (#1635).
 *
 * Only for a read whose views keep showing the answer they have when a repeat fails.
 */
export function repeatReadTimeout({ client, queryKey }: Pick<QueryFunctionContext, 'client' | 'queryKey'>) {
	return client.getQueryData(queryKey) === undefined ? undefined : { timeout: REPEAT_READ_TIMEOUT_MS };
}
