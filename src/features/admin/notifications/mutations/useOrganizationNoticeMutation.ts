import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	reportWriteFailure,
	SessionBound,
} from '@/features/admin/upgrades/staffWrite';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { useMutation } from '@tanstack/react-query';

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

/** FNV-1a, enough to tell one draft from another in a `sourceId`; it guards nothing. */
function draftHash(draft: OrganizationNoticeDraft) {
	let hash = 0x811c9dc5;
	const text = JSON.stringify(draft);
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0');
}

/**
 * Central manager answers a `create` whose `sourceId` it already used with that notice and writes nothing. So the same
 * draft sent again from one dialog, after an answer that never arrived, is the same notice; an edited draft is a new one.
 */
const noticeSourceId = (dialogNonce: string, draft: OrganizationNoticeDraft) =>
	`studio-${dialogNonce}-${draftHash(draft)}`;

export const organizationNoticeMutationKey = ['fabric-admin', 'organization-notice', 'create'] as const;

/** POST /Admin/OrganizationNotification/ `create` (systemStatus:write). */
export function useCreateOrganizationNoticeMutation() {
	return useMutation<
		{ id: string },
		Error,
		SessionBound & { draft: OrganizationNoticeDraft; dialogNonce: string }
	>({
		mutationKey: organizationNoticeMutationKey,
		mutationFn: async ({ session, draft, dialogNonce }) => {
			assertSameSession(session);
			const { data }: { data: unknown } = await apiClient.post('/Admin/OrganizationNotification/', {
				action: 'create',
				sourceId: noticeSourceId(dialogNonce, draft),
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
