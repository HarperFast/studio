import { apiClient } from '@/config/apiClient';
import { queryOptions } from '@tanstack/react-query';

export interface NamedCluster {
	id: string;
	name: string | null;
	/** With `terminatedAt`, whether it is gone (`isDeletedCluster`): its page sends a visitor away. */
	status: string | null;
	terminatedAt: string | null;
	/** On a stage: the production cluster it upgrades before. A link counts only while both clusters name each other. */
	upgradeBeforeClusterId: string | null;
	/** On a production cluster: its stage, which upgrades first. */
	upgradeAfterClusterId: string | null;
}

export interface NamedOrganization {
	id: string;
	name: string | null;
	deleted: boolean;
	/** `null`: the answer carried no cluster list, so a cluster missing from it proves nothing. */
	clusters: Map<string, NamedCluster> | null;
}

/** `null`: central manager has no organization with that id. */
type OrganizationLookup = NamedOrganization | null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

function toCluster(row: unknown): NamedCluster | null {
	if (!isRecord(row) || typeof row.id !== 'string') { return null; }
	return {
		id: row.id,
		name: text(row.name),
		status: text(row.status),
		terminatedAt: text(row.terminatedAt),
		upgradeBeforeClusterId: text(row.upgradeBeforeClusterId),
		upgradeAfterClusterId: text(row.upgradeAfterClusterId),
	};
}

export function toNamedOrganization(data: unknown, organizationId: string): OrganizationLookup {
	if (!Array.isArray(data)) { throw new Error('Central manager answered with something that is not a list.'); }
	const row = data.find((candidate) => isRecord(candidate) && candidate.id === organizationId);
	if (!isRecord(row)) { return null; }
	const clusters = Array.isArray(row.clusters)
		? new Map(
			row.clusters.map(toCluster).filter((cluster) => cluster !== null).map((cluster) => [cluster.id, cluster]),
		)
		: null;
	return { id: organizationId, name: text(row.name), deleted: row.status === 'DELETED', clusters };
}

// A cold Overview can name a few dozen organizations at once; the rest wait their turn rather than flood the API.
const MAX_IN_FLIGHT = 6;
let inFlight = 0;
const waiting: Array<() => void> = [];

async function limited<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	// A freed slot passes straight to the next waiter, so a caller arriving meanwhile cannot take it as a seventh.
	if (inFlight >= MAX_IN_FLIGHT) { await new Promise<void>((resolve) => waiting.push(resolve)); }
	else { inFlight++; }
	try {
		signal?.throwIfAborted();
		return await read();
	} finally {
		const next = waiting.shift();
		if (next) { next(); }
		else { inFlight--; }
	}
}

/**
 * An organization's name and its clusters' names, for showing names where the reports carry ids. The projection is the
 * one the billing page reads through, kept to names and the stage-link ids; it needs org:read.
 */
export function organizationNamesQueryOptions(organizationId: string) {
	return queryOptions({
		queryKey: ['fabric-admin', 'upgrades', 'names', organizationId],
		queryFn: ({ signal }) =>
			limited(async () => {
				const query = [
					`id=${encodeURIComponent(organizationId)}`,
					'select(id,name,status,clusters{id,name,status,terminatedAt,upgradeBeforeClusterId,upgradeAfterClusterId})',
				].join('&');
				// Trailing slash required to get the records array rather than the collection descriptor.
				const { data } = await apiClient.get(`/Admin/Organization/?${query}` as '/Admin/Organization/', { signal });
				return toNamedOrganization(data, organizationId);
			}, signal),
		staleTime: 5 * 60_000,
		retry: false,
		// A name that cannot be read leaves its id showing; that is not worth a toast.
		meta: { quietErrors: true },
	});
}
