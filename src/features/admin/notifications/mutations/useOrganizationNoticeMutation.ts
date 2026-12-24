import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	reportWriteFailure,
	SessionBound,
} from '@/features/admin/upgrades/staffWrite';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { useMutation } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';

export interface OrganizationNoticeDraft {
	organizationId: string;
	/** The cluster the notice is about; every member of the organization still sees it. */
	clusterId?: string;
	type: string;
	title: string;
	message: string;
	url?: string;
	startAt?: string;
	endAt: string;
	channels: string[];
}

// getRandomValues, not randomUUID: the page also runs on plain-HTTP dev hosts, where randomUUID is absent.
const randomId = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Central manager answers a `create` whose `sourceId` it already used with that notice and writes nothing. So each exact
 * draft keeps one random `sourceId` while the page is open, within one session: sent again after an answer that never
 * arrived, even from a reopened dialog, it is the same notice; any edit, or another account's draft, is a new one. A
 * posted draft's id is dropped, so posting it again is a new notice.
 */
export function useNoticeSourceIds() {
	const ids = useRef(new Map<string, string>());
	return useMemo(() => ({
		sourceIdFor(draft: OrganizationNoticeDraft, { signOutGeneration, signInRevision }: SessionBound['session']) {
			const key = JSON.stringify([signOutGeneration, signInRevision, draft]);
			const id = ids.current.get(key) ?? `studio-${randomId()}`;
			ids.current.set(key, id);
			return id;
		},
		forget(sourceId: string) {
			for (const [key, id] of ids.current) {
				if (id === sourceId) { ids.current.delete(key); }
			}
		},
	}), []);
}
export type NoticeSourceIds = ReturnType<typeof useNoticeSourceIds>;

export const organizationNoticeMutationKey = ['fabric-admin', 'organization-notice', 'create'] as const;

/** POST /Admin/OrganizationNotification/ `create` (systemStatus:write). */
export function useCreateOrganizationNoticeMutation() {
	return useMutation<
		{ id: string },
		Error,
		SessionBound & { draft: OrganizationNoticeDraft; sourceId: string }
	>({
		mutationKey: organizationNoticeMutationKey,
		mutationFn: async ({ session, draft, sourceId }) => {
			assertSameSession(session);
			const { data }: { data: unknown } = await apiClient.post('/Admin/OrganizationNotification/', {
				action: 'create',
				sourceId,
				...draft,
			});
			const notice = data as { id?: unknown; organizationId?: unknown } | null;
			if (typeof notice?.id !== 'string' || notice.organizationId !== draft.organizationId) {
				throw new UnconfirmedWriteError('Central manager answered the notice with something unexpected.');
			}
			return { id: notice.id };
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
	});
}
