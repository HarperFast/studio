import {
	getSeverity,
	type Severity,
	SEVERITY_CONFIG,
	SEVERITY_ORDER,
	type SeverityConfig,
} from '@/features/notifications/notificationHelpers';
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
 * page. A notice about one cluster links to that cluster instead (its upgrade history, for an upgrade notice).
 */
export function fromOrganizationNotice(
	notice: OrganizationNotice,
	organizationName: string,
	{ dormant, upgradesPath }: { dormant: boolean; upgradesPath: string | null },
): Notice {
	const clusterPath = notice.clusterId
		? `/${encodeURIComponent(notice.organizationId)}/${encodeURIComponent(notice.clusterId)}`
		: null;
	const fallback = isUpgradeNotice(notice)
		? (upgradesPath && clusterPath ? `${clusterPath}/upgrades` : upgradesPath)
		: clusterPath;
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

export interface StepOutcome {
	label: string;
	severity: Severity;
}

const clusters = (count: number) => `${count} ${count === 1 ? 'cluster' : 'clusters'}`;

/**
 * The step keys central manager's upgrade producers write when an upgrade failed, stuck, was missed or was skipped
 * (central-manager src/lib/upgrades/results.js, starts.js and scheduler.js), most serious first. A step carries no
 * severity of its own, so its key is what tells a failure from routine progress; any other key is routine. `summary`
 * is what a notice's steps of one kind add up to, by cluster where the key names one (a key is never repeated).
 */
const OUTCOMES: (StepOutcome & { pattern: RegExp; summary: (count: number) => string })[] = [
	{
		pattern: /^cluster-failed:/,
		label: 'Upgrade failed',
		severity: 'critical',
		summary: (count) => `${clusters(count)} did not upgrade`,
	},
	{
		pattern: /^stuck:/,
		label: 'Upgrade stuck',
		severity: 'critical',
		summary: (count) => `${clusters(count)} ${count === 1 ? 'needs' : 'need'} Harper staff`,
	},
	// Central manager marks a missed upgrade as critical as a failed one: a cluster stays behind for the month.
	{
		pattern: /^cluster-missed:/,
		label: 'Upgrade missed',
		severity: 'critical',
		summary: (count) => `${clusters(count)} not upgraded this month`,
	},
	{ pattern: /^missed$/, label: 'Upgrade missed', severity: 'critical', summary: () => 'Production not upgraded' },
	{
		pattern: /^skipped:/,
		label: 'Upgrade skipped',
		severity: 'warning',
		summary: (count) => `${clusters(count)} left out`,
	},
	{
		pattern: /^(skipped|production-held)$/,
		label: 'Upgrade skipped',
		severity: 'warning',
		summary: () => 'Upgrade skipped',
	},
];

/** Central manager stores a notice's end as `ended`, `ended-<n>` or `ended:<key>` (its notices.js `endNotice`). */
const END_STEP = /^ended(?:$|-|:)/;
/** A staff retry opens an ended notice again with a `reopened-<n>` step (its upgrades/actions.js). */
const REOPEN_STEP = /^reopened/;

/** The kind of step an end names: `ended:skipped` reports a skip, as `skipped` does. */
const reported = (key: string) => key.startsWith('ended:') ? key.slice('ended:'.length) : key;

const outcomeOf = (step: Pick<NoticeStep, 'key'>) => OUTCOMES.find(({ pattern }) => pattern.test(reported(step.key)));

/** What a step reports, when it is a failure or a change that did not happen; null for routine progress. */
export function stepOutcome(step: Pick<NoticeStep, 'key'> | null): StepOutcome | null {
	const outcome = step && outcomeOf(step);
	return outcome ? { label: outcome.label, severity: outcome.severity } : null;
}

/**
 * The steps of the notice's current run: those since it last ended, or since it was last reopened, the reopening
 * included. A notice that just ended keeps the steps that led to its end.
 */
export function currentSteps<Step extends Pick<NoticeStep, 'key'>>(timeline: Step[]): Step[] {
	for (let index = timeline.length - 1; index >= 0; index--) {
		const { key } = timeline[index];
		if (REOPEN_STEP.test(key)) { return timeline.slice(index); }
		if (END_STEP.test(key) && index < timeline.length - 1) { return timeline.slice(index + 1); }
	}
	return timeline;
}

// Each timeline is read once: the bell and the banner sort by severity, which asks for the outcome at every comparison.
// A timeline is query data, never changed in place; a new answer is a new array.
const outcomes = new WeakMap<Pick<NoticeStep, 'key'>[], StepOutcome | null>();

/**
 * The most serious failure or change that did not happen in the notice's current run, counted: a failure stays the
 * notice's outcome after a routine step follows it (a cluster's result is one step each, and others go on). Null when
 * every step of the run is routine.
 */
export function noticeOutcome(notice: Pick<Notice, 'timeline'>): StepOutcome | null {
	// A global notice has no steps.
	if (notice.timeline.length === 0) { return null; }
	const read = outcomes.get(notice.timeline);
	if (read !== undefined) { return read; }
	const counts = new Map<(typeof OUTCOMES)[number], number>();
	for (const step of currentSteps(notice.timeline)) {
		const outcome = outcomeOf(step);
		if (outcome) { counts.set(outcome, (counts.get(outcome) ?? 0) + 1); }
	}
	const worst = OUTCOMES.find((outcome) => counts.has(outcome));
	const result = worst ? { label: worst.summary(counts.get(worst) ?? 1), severity: worst.severity } : null;
	outcomes.set(notice.timeline, result);
	return result;
}

/** A notice's severity: its type's, raised by a failure in its current run. */
export function noticeSeverityConfig(notice: Pick<Notice, 'type' | 'timeline'>): SeverityConfig {
	const ofType = getSeverity(notice.type);
	const outcome = noticeOutcome(notice);
	return SEVERITY_CONFIG[
		outcome && SEVERITY_ORDER[outcome.severity] < SEVERITY_ORDER[ofType] ? outcome.severity : ofType
	];
}
