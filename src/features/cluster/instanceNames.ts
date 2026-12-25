import type { Cluster } from '@/integrations/api/api.patch';

type WithInstances = Pick<Cluster, 'instances'>;

const nameList = new Intl.ListFormat('en', { type: 'conjunction' });
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function instanceName(cluster: WithInstances | undefined, id: string): string {
	return cluster?.instances?.find((instance) => instance?.id === id)?.name || id;
}

/** `atlas`, `atlas and birch`, or a count once the names would fill the line. */
export function listInstances(cluster: WithInstances | undefined, ids: string[]): string {
	return ids.length > 3 ? `${ids.length} instances` : nameList.format(ids.map((id) => instanceName(cluster, id)));
}

/**
 * Central manager's sentences name instances by id. Every id the cluster record knows is swapped for its name in one
 * pass, so a swapped-in name is never scanned again, and an id inside a longer one, or one the sentence mentions
 * without failing, is never mistaken.
 */
export function withInstanceNames(message: string, cluster: WithInstances | undefined): string {
	const names = new Map<string, string>();
	for (const instance of cluster?.instances ?? []) {
		if (instance?.id && instance.name) {
			names.set(instance.id, instance.name);
		}
	}
	const ids = [...names.keys()].sort((a, b) => b.length - a.length);
	if (!ids.length) {
		return message;
	}
	const mention = new RegExp(`(?<![\\w-])(?:${ids.map(escapeRegExp).join('|')})(?![\\w-])`, 'g');
	return message.replace(mention, (id) => names.get(id) ?? id);
}
