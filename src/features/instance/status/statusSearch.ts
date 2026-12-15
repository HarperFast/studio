import {
	DEFAULT_PRESET_ID,
	DEFAULT_REFRESH_MS,
	getPreset,
	REFRESH_OPTIONS,
	TIME_PRESETS,
	type TimePresetId,
} from './analytics/context/timePresets';

/** Search-param schema for the instance Status route (`?tab&range&bucket&refresh&jobsRefresh`).
 *  Lives outside analytics/ so the route definition can validate search
 *  without pulling the lazy-loaded analytics bundle into the main chunk. */

export const STATUS_TAB_IDS = [
	'health',
	'traffic',
	'requests',
	'database',
	'replication',
	'storage',
	'overview',
	'jobs',
] as const;
export type StatusTabId = (typeof STATUS_TAB_IDS)[number];

export interface StatusSearch {
	tab: StatusTabId;
	range: TimePresetId;
	/** The charts' bucket size in ms, one of `range`'s resolutions; 0 means the
	 *  range's default, so a default choice stays out of the URL and a range
	 *  change can start from that range's own default. Read it through
	 *  `resolveBucketMs`. */
	bucket: number;
	/** The chart tabs' auto-refresh. */
	refresh: number;
	/** The Jobs tab's auto-refresh. It is not `refresh`, because one URL value cannot default to 60s on the
	 *  charts and to off on Jobs: switching tabs would either start Jobs polling or reset the charts' choice. */
	jobsRefresh: number;
}

/**
 * Off, so Jobs fetches when it opens and when asked. Each poll makes Harper run an unlimited
 * `select * from system.hdb_job` over the window (harper `server/jobs/jobs.ts`); push updates are
 * HarperFast/harper#3179.
 */
export const DEFAULT_JOBS_REFRESH_MS = 0;

export const STATUS_SEARCH_DEFAULTS: StatusSearch = {
	tab: 'health',
	range: DEFAULT_PRESET_ID,
	bucket: 0,
	refresh: DEFAULT_REFRESH_MS,
	jobsRefresh: DEFAULT_JOBS_REFRESH_MS,
};

/** Parses a ms search param. `Number('')` is 0, which would silently match an
 *  "Off" or "default" option — treat an empty string like a missing param.
 *  The router parses JSON, so a hand-made link can hold any value; only a
 *  number or a numeric string is read, since `Number()` of an object can throw. */
function msParam(value: unknown): number {
	if (typeof value === 'number') { return value; }
	return typeof value === 'string' && value !== '' ? Number(value) : Number.NaN;
}

function refreshOption(value: unknown, fallback: number): number {
	const ms = msParam(value);
	return REFRESH_OPTIONS.find((o) => o.value === ms)?.value ?? fallback;
}

/** A bucket the range offers and that is not its default; anything else is 0
 *  (the default), so a deep link from another range degrades to this one's. */
function bucketOption(value: unknown, range: TimePresetId): number {
	const ms = msParam(value);
	const preset = getPreset(range);
	return ms !== preset.bucketMs && preset.resolutions.includes(ms) ? ms : 0;
}

/** Normalizes raw search params to a valid `StatusSearch`; missing or invalid
 *  values fall back to defaults rather than erroring, so hand-edited or stale
 *  deep links degrade gracefully. */
export function validateStatusSearch(search: Record<string, unknown>): StatusSearch {
	const range = TIME_PRESETS.find((p) => p.id === search.range)?.id ?? STATUS_SEARCH_DEFAULTS.range;
	return {
		tab: STATUS_TAB_IDS.find((t) => t === search.tab) ?? STATUS_SEARCH_DEFAULTS.tab,
		range,
		bucket: bucketOption(search.bucket, range),
		refresh: refreshOption(search.refresh, STATUS_SEARCH_DEFAULTS.refresh),
		jobsRefresh: refreshOption(search.jobsRefresh, STATUS_SEARCH_DEFAULTS.jobsRefresh),
	};
}
