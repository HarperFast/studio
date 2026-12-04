import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { LogFilters, logFingerprint } from '../logView';

export function buildLogLink(href: string, log: ReadLogItem, source: LogFilters['log_name']): string {
	const url = new URL(href);
	const [path, query = ''] = url.hash.slice(1).split('?');
	const search = new URLSearchParams(query);
	search.delete('filter');
	search.set(
		'log',
		JSON.stringify(
			{
				timestamp: log.timestamp,
				node: log.node ?? '',
				thread: log.thread ?? '',
				fingerprint: logFingerprint(log),
				source: source ?? 'hdb.log',
			},
		),
	);
	url.hash = `${path}?${search}`;
	return url.toString();
}
