import { apiClient } from '@/config/apiClient';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions } from '@tanstack/react-query';

export interface NoticeStep {
	key: string;
	at: string;
	message: string;
}

/** One of an organization's notices, as `GET /OrganizationNotification/` returns it (central-manager 4b0ee8b1). */
export interface OrganizationNotice {
	id: string;
	organizationId: string;
	clusterId: string | null;
	type: string;
	title: string;
	message: string;
	url: string | null;
	startAt: string | null;
	endAt: string | null;
	source: string;
	/** Every step so far, oldest first. An upgrade cycle is one notice that gains a step at each event. */
	timeline: NoticeStep[];
	updatedAt: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function asStep(value: unknown): NoticeStep | null {
	if (!isRecord(value) || typeof value.key !== 'string' || typeof value.message !== 'string') { return null; }
	return { key: value.key, at: text(value.at) ?? '', message: value.message };
}

function asNotice(value: unknown, organizationId: string): OrganizationNotice | null {
	// Another organization's notice is never shown under this one, whatever the server sent.
	if (!isRecord(value) || typeof value.id !== 'string' || value.organizationId !== organizationId) { return null; }
	const timeline = Array.isArray(value.timeline)
		? value.timeline.map(asStep).filter((step): step is NoticeStep => step !== null)
		: [];
	return {
		id: value.id,
		organizationId,
		clusterId: text(value.clusterId),
		type: text(value.type) ?? '',
		title: text(value.title) ?? '',
		message: text(value.message) ?? '',
		url: text(value.url),
		startAt: text(value.startAt),
		endAt: text(value.endAt),
		source: text(value.source) ?? '',
		timeline,
		updatedAt: text(value.updatedAt),
	};
}

export const organizationNoticesQueryKey = (userId: string, organizationId: string) =>
	['organization-notifications', userId, organizationId] as const;

/**
 * The organization's most recently changed notices (central manager sends 50). Null when it answers 404 or 403: a
 * central manager without the route, or a membership that ended, so the poll stops rather than repeating the refusal.
 * An answer that is not a list is a failed read, which the poll tries again.
 * Keyed by the user too, so nothing read for one account can answer for the next.
 */
export function organizationNoticesQueryOptions(userId: string, organizationId: string) {
	return queryOptions({
		queryKey: organizationNoticesQueryKey(userId, organizationId),
		queryFn: async ({ signal }): Promise<OrganizationNotice[] | null> => {
			try {
				const { data } = await apiClient.get('/OrganizationNotification/', { params: { organizationId }, signal });
				if (!Array.isArray(data)) { throw new Error("The organization's notices answer wasn't a list."); }
				return data.map((notice) => asNotice(notice, organizationId)).filter((notice) => notice !== null);
			} catch (error) {
				const status = errorStatus(error);
				if (status === 404 || status === 403) { return null; }
				throw error;
			}
		},
		// Live updates arrive over OrganizationNoticesSubscriptions; this is the backstop, as for SystemStatus.
		refetchInterval: (query) => (query.state.data === null ? false : 60_000),
		// The poll is the retry; one quick retry covers a blip on the first read.
		retry: 1,
		staleTime: 30_000,
		meta: { quietErrors: true },
	});
}
