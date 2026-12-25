import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { LogFiltersFormSchema } from '@/integrations/api/instance/status/logFiltersFormSchema';
import { z } from 'zod';

export type LogFilters = z.infer<typeof LogFiltersFormSchema>;
export type LogFileName = NonNullable<LogFilters['log_name']>;
export type TimeRange = '15' | '60' | '1440' | 'latest' | 'custom';
export const DEFAULT_LOG_FILTERS: LogFilters = {
	log_name: 'hdb.log',
	limit: '100',
	level: 'undefined',
	from: '',
	until: '',
	filter: '',
};

/**
 * A link's view of one application: whatever Harper logged that contains its name, however long ago. A limit
 * of 1,000, `read_log`'s own default, because Harper reads only the last `(limit + 5) * 200` bytes of the log
 * for the newest lines (harper `utility/logging/readLog.ts`): at the page's usual 100 that is 21 KB, which a
 * busy instance fills without the application writing a line.
 */
export function applicationFilters(application: string): LogFilters {
	return { ...withTimeRange(DEFAULT_LOG_FILTERS, 'latest'), limit: '1000', filter: application };
}

export function localDateTime(date: Date): string {
	const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
	return local.toISOString().slice(0, 23);
}

export function withTimeRange(filters: LogFilters, range: TimeRange): LogFilters {
	if (range === 'custom') { return { ...filters, relative_minutes: undefined }; }
	return { ...filters, relative_minutes: range === 'latest' ? undefined : range, from: '', until: '' };
}

export function validDateRange(from?: string | null, until?: string | null): boolean {
	const start = from ? Date.parse(from) : -Infinity;
	const end = until ? Date.parse(until) : Infinity;
	return !Number.isNaN(start) && !Number.isNaN(end) && start <= end;
}

export function surroundingFilters(filters: LogFilters, timestamp: string): LogFilters {
	const time = Date.parse(timestamp);
	return {
		...filters,
		filter: '',
		relative_minutes: undefined,
		level: 'undefined',
		limit: '1000',
		from: new Date(time - 30000).toISOString(),
		until: new Date(time + 30000).toISOString(),
	};
}

function canViewLogContext(timestamp: string): boolean {
	const time = Date.parse(timestamp);
	return /^\d{4}-\d{2}-\d{2}T/.test(timestamp) && time >= 30000 && time < Date.UTC(9999, 0, 1) - 86400000;
}

const targetSchema = z.object({
	timestamp: z.string().max(64).refine(canViewLogContext),
	node: z.string().max(512),
	thread: z.string().max(256),
	fingerprint: z.string().max(32),
	source: z.enum(['hdb.log', 'system.log']),
});
type LogTarget = z.infer<typeof targetSchema>;

export function logFingerprint(log: Pick<ReadLogItem, 'level' | 'message'>): string {
	let hash = 2166136261;
	const text = JSON.stringify([log.level, log.message]);
	for (let i = 0; i < text.length; i++) { hash = Math.imul(hash ^ text.charCodeAt(i), 16777619); }
	return (hash >>> 0).toString(36);
}

export function parseLogTarget(value: unknown): LogTarget | undefined {
	if (typeof value === 'string') {
		if (value.length > 2048) { return; }
		try {
			value = JSON.parse(value);
		} catch {
			return;
		}
	}
	return targetSchema.safeParse(value).data;
}

export interface LogSearch {
	/** A bookmarked entry, which wins over `application`. */
	log?: LogTarget;
	/** Opens the page searching for this application's name. */
	application?: string;
}

/** A name as `get_studio_configuration` gives a component's, so any page's application is one. */
const APPLICATION_NAME = /^[\w@./-]{1,128}$/;

export function parseLogApplication(value: unknown): string | undefined {
	return typeof value === 'string' && APPLICATION_NAME.test(value) ? value : undefined;
}

export function validateLogSearch(search: Record<string, unknown>): LogSearch {
	const log = parseLogTarget(search.log);
	const application = parseLogApplication(search.application);
	return { ...(log ? { log } : {}), ...(application ? { application } : {}) };
}

export function logMatchesTarget(log: ReadLogItem, target: LogTarget): boolean {
	return Date.parse(log.timestamp) === Date.parse(target.timestamp) && (log.node ?? '') === target.node
		&& (log.thread ?? '') === target.thread && logFingerprint(log) === target.fingerprint;
}
