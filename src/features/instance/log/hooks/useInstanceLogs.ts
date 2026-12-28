import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { clampReadLogLimit, getReadLogQueryOptions, ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { LogFiltersFormSchema } from '@/integrations/api/instance/status/logFiltersFormSchema';
import { streamReadLog } from '@/integrations/api/instance/status/streamReadLog';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useReducer, useRef } from 'react';
import { z } from 'zod';
import { LIVE_LOG_BUFFER_FLOOR, mergeReadLogs } from './mergeReadLogs';
import { INITIAL_STREAM_STATE, streamReducer } from './streamReducer';
import { useSupportsLogSSE } from './useSupportsLogSSE';

type LogFilters = z.infer<typeof LogFiltersFormSchema>;

/** How the logs are currently sourced, for UI messaging. */
export type LogTransport = 'idle' | 'streaming' | 'polling';

export interface UseInstanceLogsParams {
	params: InstanceClientIdConfig & InstanceTypeConfig;
	logFilters: LogFilters;
	replicated: boolean;
	/** The "Live" toggle. Off → one fetch + manual refresh; on → SSE tail, else 5s polling. */
	live: boolean;
	/** Fixed bookmark context; disables tailing. */
	contextTimestamp?: string;
	/** `false` polls instead of streaming. A stream only ever carries the lines of the instance that answers it. */
	stream?: boolean;
	/**
	 * Goes on reading every 5s beside the stream. Harper's stream holds the newest line back until the next
	 * one is written, so without this the line someone is waiting for can stay out of sight.
	 */
	pollBesideStream?: boolean;
	/** The caller shows a failed read itself, so it isn't toasted as well. */
	reportsOwnFailure?: boolean;
}

export interface UseInstanceLogsResult {
	logs: ReadLogItem[];
	isLoading: boolean;
	isFetching: boolean;
	refetch: () => Promise<unknown>;
	/** `'streaming'` over SSE, `'polling'` on the 5s fallback, `'idle'` when not live. */
	transport: LogTransport;
	/** Fetch failure; previously loaded rows may still be available. */
	error: unknown;
	/** The last read that finished failed. A retry of a log that never loaded clears `error`, but not this. */
	failed: boolean;
}

/** Fall back to Harper's own `read_log` default when the user clears the limit field. */
const DEFAULT_LIMIT = 1000;
/** Batch streamed entries into at most one render per this interval (a chatty tail safety net). */
const FLUSH_INTERVAL_MS = 250;

function parseLimit(limit: LogFilters['limit']): number {
	return clampReadLogLimit(limit) ?? DEFAULT_LIMIT;
}

/** Stable identity for the filter set, so effects restart only when the requested slice changes. */
function filtersKey(logFilters: LogFilters, replicated: boolean, contextTimestamp?: string): string {
	return JSON.stringify([
		contextTimestamp,
		logFilters.relative_minutes,
		logFilters.limit,
		logFilters.level,
		logFilters.from,
		logFilters.until,
		logFilters.log_name,
		logFilters.filter,
		replicated,
	]);
}

/**
 * Single source of truth for the logs view: subscribes to `read_log` over SSE when the
 * connection supports it, and transparently falls back to the existing 5s polling otherwise
 * (proxy connection, an instance that doesn't stream, or a stream that errors/ends).
 *
 * The buffered React Query snapshot is always present — it provides the initial backlog and
 * becomes the polling source on fallback — and live entries are merged on top of it, so the
 * table never flickers when the transport switches.
 */
export function useInstanceLogs(
	{
		params,
		logFilters,
		replicated,
		live,
		contextTimestamp,
		stream: mayStream = true,
		pollBesideStream = false,
		reportsOwnFailure = false,
	}: UseInstanceLogsParams,
): UseInstanceLogsResult {
	const supportsSSE = useSupportsLogSSE();
	const [stream, dispatch] = useReducer(streamReducer, INITIAL_STREAM_STATE);

	const useSSE = live && mayStream && !contextTimestamp && supportsSSE && !stream.fellBack;
	const key = filtersKey(logFilters, replicated, contextTimestamp);
	const limit = parseLimit(logFilters.limit);
	// Retain at least `limit` live entries so a user asking for a large slice still sees a
	// contiguous tail rather than the oldest streamed lines silently dropping (polling is off
	// while streaming, so there is no backfill to close such a gap).
	const retainCap = Math.max(LIVE_LOG_BUFFER_FLOOR, limit);

	const query = useQuery({
		...getReadLogQueryOptions({
			...params,
			logFilters,
			replicated,
			contextTimestamp,
			// The SSE tail carries live updates itself, so it is polled beside only for a caller that asks.
			isAutoRefreshEnabled: live && !contextTimestamp && (!useSSE || pollBesideStream),
		}),
		meta: { reportsOwnFailure },
	});

	// A new entity or filter set is a new subscription context — drop stale live entries and any
	// fall-back. Deliberately NOT keyed on `live`: toggling Live off must keep the streamed tail
	// on screen (otherwise the table jumps back to the pre-Live snapshot with no signal).
	useEffect(() => {
		dispatch({ kind: 'reset' });
	}, [params.entityId, key]);

	// A view with no Live switch to turn back on would list an ended stream's lines as the latest for good.
	useEffect(() => {
		if (pollBesideStream) { dispatch({ kind: 'superseded', read: query.data ?? [] }); }
	}, [pollBesideStream, query.dataUpdatedAt]);

	// Turning Live back on after a fall-back should re-attempt SSE — but without discarding the
	// entries already on screen, so only the fall-back flag is cleared.
	useEffect(() => {
		if (live) {
			dispatch({ kind: 'retry' });
		}
	}, [live]);

	// Keep the latest filters/replicated in refs so the tail can send the current slice without
	// tearing the stream down on every keystroke — it restarts only when `key` changes below.
	const streamArgsRef = useRef({ logFilters, replicated });
	streamArgsRef.current = { logFilters, replicated };

	useEffect(() => {
		if (!useSSE) {
			return;
		}
		const controller = new AbortController();
		let pending: ReadLogItem[] = [];
		const flush = () => {
			if (pending.length > 0 && !controller.signal.aborted) {
				const batch = pending;
				pending = [];
				dispatch({ kind: 'append', entries: batch, cap: retainCap });
			}
		};
		const flushTimer = setInterval(flush, FLUSH_INTERVAL_MS);

		streamReadLog({
			connection: { id: params.entityId },
			logFilters: streamArgsRef.current.logFilters,
			replicated: streamArgsRef.current.replicated,
			signal: controller.signal,
			onEntry: (entry) => pending.push(entry),
		})
			.catch(() => {
				// SSEUnsupported / SSEOperation / transport errors all mean: stop trusting SSE for
				// this slice and let the query poll. A caller-driven abort is filtered out below.
			})
			.finally(() => {
				clearInterval(flushTimer);
				if (controller.signal.aborted) {
					return;
				}
				flush();
				// The tail is over (clean end or error). Poll to keep catching new entries.
				dispatch({ kind: 'fellBack' });
				// A read already under way may predate the last lines, and would replace them with less.
				if (pollBesideStream) { void query.refetch(); }
			});

		return () => {
			clearInterval(flushTimer);
			controller.abort();
		};
	}, [useSSE, params.entityId, key]);

	const merged = useMemo(() => mergeReadLogs(query.data ?? [], stream.entries, limit), [
		query.data,
		stream.entries,
		limit,
	]);
	const visible = useRef<ReadLogItem[]>([]);
	const logs = useMemo(() => {
		if (!logFilters.relative_minutes || contextTimestamp) {
			visible.current = merged;
			return merged;
		}
		const cutoff = Date.now() - Number(logFilters.relative_minutes) * 60000;
		const next = merged.filter(entry => {
			const time = Date.parse(entry.timestamp);
			return Number.isNaN(time) || time >= cutoff;
		});
		if (next.length === visible.current.length && next.every((entry, index) => entry === visible.current[index])) {
			return visible.current;
		}
		visible.current = next;
		return next;
	}, [merged, query.dataUpdatedAt, logFilters.relative_minutes, contextTimestamp]);

	const transport: LogTransport = useSSE ? 'streaming' : live && !contextTimestamp ? 'polling' : 'idle';

	return {
		logs,
		isLoading: query.isLoading,
		isFetching: query.isFetching,
		refetch: () => query.refetch(),
		transport,
		error: query.error,
		failed: query.errorUpdatedAt > query.dataUpdatedAt,
	};
}
