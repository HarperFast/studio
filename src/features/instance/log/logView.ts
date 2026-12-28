import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { LogFiltersFormSchema } from '@/integrations/api/instance/status/logFiltersFormSchema';
import { z } from 'zod';

export type LogFilters = z.infer<typeof LogFiltersFormSchema>;
/** `read_log` matches one level exactly, so "Warn" doesn't include errors. */
export const LOG_LEVELS = [
	{ value: 'undefined', label: 'All' },
	{ value: 'notify', label: 'Notify' },
	{ value: 'error', label: 'Error' },
	{ value: 'warn', label: 'Warn' },
	{ value: 'info', label: 'Info' },
	{ value: 'debug', label: 'Debug' },
	{ value: 'trace', label: 'Trace' },
] as const satisfies { value: LogFilters['level']; label: string }[];
export type TimeRange = '15' | '60' | '1440' | 'latest' | 'custom';
export const DEFAULT_LOG_FILTERS: LogFilters = {
	log_name: 'hdb.log',
	limit: '100',
	level: 'undefined',
	from: '',
	until: '',
	filter: '',
};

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

export function validateLogSearch(search: Record<string, unknown>): { log?: LogTarget } {
	const log = parseLogTarget(search.log);
	return log ? { log } : {};
}

export function logMatchesTarget(log: ReadLogItem, target: LogTarget): boolean {
	return Date.parse(log.timestamp) === Date.parse(target.timestamp) && (log.node ?? '') === target.node
		&& (log.thread ?? '') === target.thread && logFingerprint(log) === target.fingerprint;
}
