import type { NoticeStep, OrganizationNotice } from '@/features/notifications/organizationNotices';
import type { SystemStatusNotification } from '@/integrations/api/api.patch';

/** What the bell, the banner and the notifications page show: a global notice or one of an organization's. */
export interface Notice {
	/** Unique across both sources; the React key. */
	key: string;
	/** What a dismissal records (`AckedNotificationIds`). */
	ackKey: string;
	source: 'system' | 'organization';
	type: string | null | undefined;
	/** An organization notice's one-line summary; a global notice has only its message. */
	title: string | null;
	message: string;
	url: string | null | undefined;
	startAt: string | number | null | undefined;
	endAt: string | number | null | undefined;
	organization: { id: string; name: string } | null;
	/** Oldest first; empty for a global notice. */
	timeline: NoticeStep[];
	/** Kept on the notifications page but out of the bell and the banner (see `useNotices`). */
	dormant: boolean;
}

const ORGANIZATION_ACK_PREFIX = 'organization:';

/**
 * An organization notice's dismissal names its step count, so a notice that gains a step shows again: an upgrade cycle
 * is one notice, and a later failed step must not stay hidden behind a dismissed "scheduled" one. Every change central
 * manager shows members appends a step (central-manager src/lib/notifications/DESIGN.md), a reopened notice included.
 */
export function organizationAckKey(notice: Pick<OrganizationNotice, 'id' | 'timeline'>): string {
	return `${ORGANIZATION_ACK_PREFIX}${notice.id}:${notice.timeline.length}`;
}

/**
 * An organization ack key's notice part (shared by every step count of that notice) and its step count; null for a
 * global notice's id.
 */
export function parseOrganizationAckKey(ackKey: string): { notice: string; steps: number } | null {
	if (!ackKey.startsWith(ORGANIZATION_ACK_PREFIX)) { return null; }
	const split = ackKey.lastIndexOf(':') + 1;
	const steps = Number(ackKey.slice(split));
	return Number.isSafeInteger(steps) ? { notice: ackKey.slice(0, split), steps } : null;
}

export function isUpgradeNotice(notice: Pick<Notice, 'type'>): boolean {
	return (notice.type ?? '').trim().toLowerCase() === 'upgrade';
}

export function fromSystemStatus(notification: SystemStatusNotification): Notice {
	return {
		key: `system:${notification.id}`,
		// Unchanged from before organization notices, so dismissals already stored still apply.
		ackKey: notification.id,
		source: 'system',
		type: notification.type,
		title: null,
		message: notification.message,
		url: notification.url,
		startAt: notification.startAt,
		endAt: notification.endAt,
		organization: null,
		timeline: [],
		dormant: false,
	};
}

/**
 * `upgradesPath` is the organization's Upgrades page while its upgrades are on: an upgrade notice carries no link of
 * its own, and the email central manager sends with it links to the notifications page and sends readers on to that
 * page.
 */
export function fromOrganizationNotice(
	notice: OrganizationNotice,
	organizationName: string,
	{ dormant, upgradesPath }: { dormant: boolean; upgradesPath: string | null },
): Notice {
	const fallback = isUpgradeNotice(notice) ? upgradesPath : null;
	return {
		key: `organization:${notice.organizationId}:${notice.id}`,
		ackKey: organizationAckKey(notice),
		source: 'organization',
		type: notice.type,
		title: notice.title || null,
		message: notice.message,
		url: notice.url ?? fallback,
		startAt: notice.startAt,
		endAt: notice.endAt,
		organization: { id: notice.organizationId, name: organizationName },
		timeline: notice.timeline,
		dormant,
	};
}

/** The step that changed the notice last, which the bell and the banner show under its title. */
export function latestStep(notice: Pick<Notice, 'timeline'>): NoticeStep | null {
	return notice.timeline.at(-1) ?? null;
}
