import type { ClusterUpgrade, CycleStatus, UpgradeSlot } from '@/features/upgrades/types';

/** `YYYY-MM` as "December 2026". */
export function formatMonth(month: string): string {
	const [year, monthNumber] = String(month).split('-').map(Number);
	if (!year || !monthNumber) { return month; }
	return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(
		new Date(Date.UTC(year, monthNumber - 1, 1)),
	);
}

/** The value a `datetime-local` input shows for an instant, in UTC. */
export function toUtcInputValue(value: string | null | undefined): string {
	if (!value) { return ''; }
	const date = new Date(value);
	return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16) : '';
}

/** A `datetime-local` value read as UTC (the browser would read it in the local zone), or null when unreadable. */
export function fromUtcInputValue(value: string): string | null {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) { return null; }
	const date = new Date(`${value}Z`);
	return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const ORDINALS = ['first', 'second', 'third', 'fourth'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday'];

/** "the second Tuesday of each month, 15:00 UTC". */
export function describeSlot(slot: UpgradeSlot): string {
	const week = ORDINALS[slot.week - 1] ?? `${slot.week}th`;
	const weekday = WEEKDAYS[slot.weekday - 1] ?? `weekday ${slot.weekday}`;
	return `the ${week} ${weekday} of each month, ${String(slot.startHourUtc).padStart(2, '0')}:00 UTC`;
}

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? '' : 's'}`;

/** A whole number of days central manager sent, or null for none or anything else. */
export function dayCount(value: unknown): number | null {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** "2 working days (Monday to Thursday)", as central manager counts the stage-to-production gap. */
export const workingDays = (days: number) => `${count(days, 'working day')} (Monday to Thursday)`;

/** "5 business days (Monday to Friday)", as central manager counts the notice lead. */
export const businessDays = (days: number) => `${count(days, 'business day')} (Monday to Friday)`;

/** An unknown value reads as this rather than as the word central manager stored. */
const UNKNOWN_STATUS = 'Status unknown';

const CYCLE_STATUS_LABELS: Record<CycleStatus, string> = {
	planned: 'Planned',
	notified: 'Notice sent',
	stage: 'Upgrading stage clusters',
	validating: 'Checking stage clusters',
	production: 'Upgrading production clusters',
	done: 'Done',
	skipped: 'Skipped',
	missed: 'Missed',
};

export function describeCycleStatus(status: string): string {
	return CYCLE_STATUS_LABELS[status as CycleStatus] ?? UNKNOWN_STATUS;
}

type UpgradeStatus = ClusterUpgrade['status'];

const UPGRADE_STATUS_LABELS: Record<UpgradeStatus, string> = {
	planned: 'Planned',
	due: 'Waiting to start',
	running: 'Running',
	done: 'Upgraded',
	failed: 'Failed',
	skipped: 'Skipped',
	missed: 'Missed',
};

export function describeUpgradeStatus(status: string): string {
	return UPGRADE_STATUS_LABELS[status as UpgradeStatus] ?? UNKNOWN_STATUS;
}

export const UPGRADE_STATUS_VARIANT: Partial<
	Record<UpgradeStatus, 'success' | 'destructive' | 'warning' | 'outline' | 'secondary'>
> = {
	done: 'success',
	failed: 'destructive',
	running: 'secondary',
	skipped: 'warning',
	missed: 'warning',
};

const SOURCE_LABELS: Record<string, string> = {
	'scheduled': 'Monthly upgrade',
	'free-tier': 'Free cluster upgrade',
	'early': 'Started by your organization',
	'catch-up': 'Catch-up upgrade',
	'emergency': 'Urgent fix',
	'rollback': 'Rollback',
	'staff': 'Started by Harper staff',
};

export function describeSource(source: string): string {
	return SOURCE_LABELS[source] ?? 'Other upgrade';
}

export function describeRole(role: ClusterUpgrade['role']): string {
	return role === 'stage' ? 'Stage' : role === 'production' ? 'Production' : role === 'free' ? 'Free cluster' : '—';
}

const NOT_DONE: ReadonlySet<string> = new Set(['failed', 'skipped', 'missed']);

/**
 * Which Harper version a row is about, labelled so a change that did not happen never reads as one: the arrow only for
 * a finished upgrade, otherwise the target with the version the cluster ran before (`detail`).
 */
export function describeVersions(
	upgrade: Pick<ClusterUpgrade, 'status' | 'fromVersion' | 'toVersion'>,
): { main: string; detail: string | null } {
	const { status, fromVersion: from, toVersion: to } = upgrade;
	if (status === 'done') {
		return { main: from && to ? `${from} → ${to}` : (to ?? from ?? '—'), detail: null };
	}
	const main = to ? `Target ${to}` : NOT_DONE.has(status) ? 'No target chosen' : 'Target not chosen yet';
	if (!from) { return { main, detail: null }; }
	return {
		main,
		detail: status === 'skipped' || status === 'missed'
			? `Stayed on ${from}`
			: status === 'failed'
			? `Was on ${from}`
			: `Installed ${from}`,
	};
}

/** Which of a row's times it shows, and whether that is when it was meant to run or when it did. */
export function describeWhen(
	upgrade: Pick<ClusterUpgrade, 'status' | 'scheduledAt' | 'startedAt' | 'finishedAt'>,
): { label: string; at: string | null } {
	const { status, scheduledAt, startedAt, finishedAt } = upgrade;
	if ((status === 'done' || status === 'failed') && finishedAt) {
		return { label: status === 'done' ? 'Finished' : 'Ended', at: finishedAt };
	}
	if ((status === 'running' || status === 'failed') && startedAt) { return { label: 'Started', at: startedAt }; }
	if (NOT_DONE.has(status)) { return { label: 'Was scheduled', at: scheduledAt }; }
	return { label: 'Scheduled', at: scheduledAt };
}

/**
 * The texts central manager stored for a skipped month or cycle before it worded them for customers itself
 * (central-manager `noticeCopy.js` `CYCLE_SKIP_SENTENCES`, which these mirror). A newer server sends the right-hand
 * sentence, which passes through.
 */
const STORED_SKIP_REASONS: [string | RegExp, string][] = [
	['A blackout covers the rest of the month.', 'A period without automatic upgrades covers the rest of the month.'],
	[
		'Its stage ran late, and production cannot keep its spacing after it this month.',
		'Its stage upgrade could not start in time to leave room for production this month.',
	],
	[
		'Its notice time passed while automatic upgrades were off or Central Manager was down.',
		"Its notice time passed while Harper's automatic upgrades were not running.",
	],
	[
		'Its pin time passed while automatic upgrades were off or Central Manager was down.',
		"Its start time passed while Harper's automatic upgrades were not running.",
	],
	[
		'Its pin time passed while its pinned builds kept changing (or its members did) before each pin.',
		'The Harper builds and clusters it covers kept changing until its start time passed.',
	],
	[
		'Its production time passed while automatic upgrades were off or Central Manager was down.',
		"The upgrade time passed while Harper's automatic upgrades were not running.",
	],
	[
		/^An upgrade exception \(.+\) leaves the organization out\.$/,
		'Harper staff set your organization to be left out of automatic upgrades.',
	],
	['Its dates moved after their notice time.', 'Its dates changed after its notice time had passed.'],
	[
		'A blackout covers the stage day for the rest of the month.',
		'A period without automatic upgrades covers the rest of the month.',
	],
	[
		'A blackout leaves no production day in the month after the stage day.',
		'A period without automatic upgrades leaves no production day this month.',
	],
	['The slot names a day this month does not have.', 'Your slot names a day this month does not have.'],
	[
		/^Replaced by (free-tier rounds|round \S+ before it started)\.$/,
		'A newer upgrade of free clusters took its place.',
	],
];

/** Why a month or a cycle is skipped, in words for the organization's members. */
export function describeSkipReason(reason: string): string {
	const text = reason.trim();
	const known = STORED_SKIP_REASONS.find(([stored]) =>
		typeof stored === 'string' ? stored === text : stored.test(text)
	);
	return known?.[1] ?? text;
}
