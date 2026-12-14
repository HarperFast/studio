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
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { scheduleRefreshInterval } from './refreshPolicy';

export const scaleScheduleQueryKey = (clusterId: string) => ['scaleSchedule', clusterId] as const;

/**
 * The cluster's schedule, shared by the page, the overview chip and the cluster editor's line. Only the page polls
 * (see {@link useScaleSchedulePage}); every reader refetches on focus. A 404 is a cluster the caller may not see, and
 * an unreadable body is never retried: both are answers, and neither may read as "no schedule".
 */
export function scaleScheduleQueryOptions(clusterId: string | undefined, enabled = true) {
	return queryOptions({
		queryKey: scaleScheduleQueryKey(clusterId ?? ''),
		queryFn: () => getScaleSchedule(clusterId!),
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
	const sentAt = Date.now();
	const read = await getScaleSchedule(clusterId);
	const key = scaleScheduleQueryKey(clusterId);
	// A read or a refusal the page received after this one was sent is newer: this one must not roll it back.
	const newer = () => {
		const cached = queryClient.getQueryState(key);
		return !!cached && Math.max(cached.dataUpdatedAt, cached.errorUpdatedAt) >= sentAt;
	};
	if (!newer()) {
		await queryClient.cancelQueries({ queryKey: key, exact: true });
		if (!newer()) { queryClient.setQueryData(key, read); }
	}
	return read;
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
		onMutate: () => ({ sentAt: Date.now() }),
		networkMode: 'always',
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if (!readScaleScheduleRefusal(error)) {
				console.error(error);
			}
		},
		onSuccess: async (read, { clusterId }, context) => {
			if (!read) { return; }
			const key = scaleScheduleQueryKey(clusterId);
			// An older poll still in flight must not land on top of what the write returned, nor this on anything newer.
			await queryClient.cancelQueries({ queryKey: key, exact: true });
			const state = queryClient.getQueryState<ScaleScheduleRead>(key);
			const cachedRevision = state?.data?.schedule?.revision ?? -1;
			const newer = !!state && Math.max(state.dataUpdatedAt, state.errorUpdatedAt) >= (context?.sentAt ?? 0)
				&& (cachedRevision > (read.schedule?.revision ?? -1) || !!state.error);
			if (!newer) { queryClient.setQueryData(key, read); }
		},
		onSettled: (_data, _error, { clusterId }) =>
			queryClient.invalidateQueries({ queryKey: scaleScheduleQueryKey(clusterId), exact: true }),
	});
}
