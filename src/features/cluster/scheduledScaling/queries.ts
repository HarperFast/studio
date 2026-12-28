import { scheduledScalingEnabled } from '@/config/constants';
import {
	cancelScaleSchedule,
	changeScaleSchedule,
	createScaleSchedule,
	getScaleSchedule,
	readScaleScheduleRefusal,
	ScaleScheduleChange,
	ScaleScheduleCreate,
	ScaleScheduleParseError,
	ScaleScheduleRead,
} from '@/integrations/api/cluster/scaleSchedule';
import { errorStatus } from '@/lib/errorStatus';
import { nextObservationStamp } from '@/lib/restart/restartTracker';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { QueryClient, queryOptions, QueryState, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { scheduleRefreshInterval } from './refreshPolicy';

export const scaleScheduleQueryKey = (clusterId: string) => ['scaleSchedule', clusterId] as const;

/**
 * When each read, failure or write answer was asked for, on a stamp that only goes up: two answers landing in one
 * millisecond, or after the clock stepped back, still order by when they were sent. Kept beside each answer, so what
 * the cache holds keeps the read's own shape.
 */
const askedAt = new WeakMap<object, number>();

function stamp<T>(value: T, at: number): T {
	if (value && typeof value === 'object') { askedAt.set(value, at); }
	return value;
}

const stampOf = (value: unknown) => value && typeof value === 'object' ? askedAt.get(value) ?? -Infinity : -Infinity;

/** When the read or write that produced this answer (a read, or its error) was asked for; `-Infinity` if unknown. */
export const answerAskedAt = stampOf;

async function readSchedule(clusterId: string): Promise<ScaleScheduleRead> {
	const at = nextObservationStamp();
	try {
		return stamp(await getScaleSchedule(clusterId), at);
	} catch (error) {
		throw stamp(error, at);
	}
}

/**
 * The cluster's schedule, shared by the page, the overview chip and the cluster editor's line. Only the page polls
 * (see {@link useScaleSchedulePage}); every reader refetches on focus. A 404 is a cluster the caller may not see, and
 * an unreadable body is never retried: both are answers, and neither may read as "no schedule".
 */
export function scaleScheduleQueryOptions(clusterId: string | undefined, enabled = true) {
	return queryOptions({
		queryKey: scaleScheduleQueryKey(clusterId ?? ''),
		queryFn: () => readSchedule(clusterId!),
		// Each answer keeps its own stamp: one equal to the last must not be swapped for the older object.
		structuralSharing: false,
		enabled: scheduledScalingEnabled && enabled && !!clusterId,
		retry: (failureCount, error) => {
			const status = errorStatus(error);
			return failureCount < 1 && !(error instanceof ScaleScheduleParseError)
				&& !(status !== undefined && status >= 400 && status < 500);
		},
		refetchOnWindowFocus: 'always',
		// The page shows a failed read itself; the chip and the editor's line just stay away.
		meta: { reportsOwnFailure: true, keptOnEntitySignOut: true },
	});
}

export function useScaleSchedulePage(clusterId: string) {
	return useQuery({
		...scaleScheduleQueryOptions(clusterId),
		refetchInterval: (query) =>
			pollUnlessForbidden(scheduleRefreshInterval(query.state.data as ScaleScheduleRead | undefined, Date.now()))(
				query,
			),
	});
}

/**
 * Reads the schedule now, past the cache: a poll paused offline would make `fetchQuery` wait for the network and
 * carry on whenever it returned, and one already in flight may predate the press. The page then shows this read.
 */
export async function readScheduleNow(queryClient: QueryClient, clusterId: string): Promise<ScaleScheduleRead> {
	const read = await readSchedule(clusterId);
	const key = scaleScheduleQueryKey(clusterId);
	const cached = () => queryClient.getQueryState<ScaleScheduleRead>(key);
	let newer = cachedIsNewer(cached(), read);
	if (!newer) {
		await queryClient.cancelQueries({ queryKey: key, exact: true });
		newer = cachedIsNewer(cached(), read);
		if (!newer) { queryClient.setQueryData(key, read); }
	}
	if (newer === 'refusal') { throw cached()!.error; }
	return newer === 'data' ? cached()!.data! : read;
}

/**
 * Whether the page holds something newer than `read`. A refusal asked for after it comes first: this person may no
 * longer see the schedule. Then the higher revision (the control plane's own order), then the later-asked read. A
 * failed poll that isn't a refusal holds nothing newer.
 */
function cachedIsNewer(
	state: QueryState<ScaleScheduleRead> | undefined,
	read: ScaleScheduleRead,
): 'data' | 'refusal' | false {
	if (!state) { return false; }
	const asked = stampOf(read);
	if (
		state.status === 'error' && [401, 403, 404].includes(errorStatus(state.error) ?? 0) && stampOf(state.error) > asked
	) {
		return 'refusal';
	}
	const cachedRevision = state.data?.schedule?.revision ?? -1;
	const readRevision = read.schedule?.revision ?? -1;
	return state.data
			&& (cachedRevision > readRevision || (cachedRevision === readRevision && stampOf(state.data) > asked))
		? 'data'
		: false;
}

export type ScheduleWrite =
	| { kind: 'create'; clusterId: string; body: ScaleScheduleCreate }
	| { kind: 'change'; clusterId: string; body: ScaleScheduleChange }
	| { kind: 'cancel'; clusterId: string; revision: number };

function sendScheduleWrite(write: ScheduleWrite): Promise<ScaleScheduleRead | null> {
	switch (write.kind) {
		case 'create':
			return createScaleSchedule(write.clusterId, write.body);
		case 'change':
			return changeScaleSchedule(write.clusterId, write.body);
		case 'cancel':
			return cancelScaleSchedule(write.clusterId, write.revision);
	}
}

/**
 * Every schedule write. Its failures are shown beside the control that sent them, so the global toast is off; a
 * refusal is an expected answer and isn't reported. `networkMode: 'always'`: a billable change made offline fails
 * now, rather than going out whenever the connection returns.
 */
export function useScaleScheduleWrite() {
	const queryClient = useQueryClient();
	return useMutation<ScaleScheduleRead | null, Error, ScheduleWrite, { sentAt: number }>({
		mutationKey: ['scaleScheduleWrite'],
		mutationFn: sendScheduleWrite,
		onMutate: () => ({ sentAt: nextObservationStamp() }),
		networkMode: 'always',
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if (!readScaleScheduleRefusal(error)) {
				console.error(error);
			}
		},
		onSuccess: async (read, { clusterId }, context) => {
			if (!read) { return; }
			stamp(read, context?.sentAt ?? -Infinity);
			const key = scaleScheduleQueryKey(clusterId);
			// An older poll still in flight must not land on top of what the write returned, nor this on anything newer.
			await queryClient.cancelQueries({ queryKey: key, exact: true });
			if (!cachedIsNewer(queryClient.getQueryState<ScaleScheduleRead>(key), read)) {
				queryClient.setQueryData(key, read);
			}
		},
		// Not awaited: the write's verdict must not wait on a refresh that a lost connection can pause.
		onSettled: (_data, _error, { clusterId }) => {
			void queryClient.invalidateQueries({ queryKey: scaleScheduleQueryKey(clusterId), exact: true });
		},
	});
}
