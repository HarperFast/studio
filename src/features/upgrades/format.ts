import type { ClusterUpgrade, CycleStatus, UpgradeSlot } from '@/features/upgrades/types';

const UTC = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	weekday: 'short',
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

/** Central manager's upgrade window is defined in UTC, so its dates are shown and entered in UTC. */
export function formatUtc(value: string | null | undefined): string {
	if (!value) { return '—'; }
	const date = new Date(value);
	return Number.isFinite(date.getTime()) ? `${UTC.format(date)} UTC` : '—';
}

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

export const CYCLE_STATUS_LABELS: Record<CycleStatus, string> = {
	planned: 'Planned',
	notified: 'Notice sent',
	stage: 'Upgrading stage clusters',
	validating: 'Checking stage clusters',
	production: 'Upgrading production clusters',
	done: 'Done',
	skipped: 'Skipped',
	missed: 'Missed',
};

export const UPGRADE_STATUS_LABELS: Record<ClusterUpgrade['status'], string> = {
	planned: 'Planned',
	due: 'Due',
	running: 'Running',
	done: 'Done',
	failed: 'Failed',
	skipped: 'Skipped',
	missed: 'Missed',
};

const SOURCE_LABELS: Record<string, string> = {
	'scheduled': 'Monthly upgrade',
	'free-tier': 'Free-tier round',
	'early': 'Started by your organization',
	'catch-up': 'Catch-up',
	'emergency': 'Urgent fix',
	'rollback': 'Rollback',
	'staff': 'Harper staff',
};

export function describeSource(source: string): string {
	return SOURCE_LABELS[source] ?? source;
}

export function describeRole(role: ClusterUpgrade['role']): string {
	return role === 'stage' ? 'Stage' : role === 'production' ? 'Production' : role === 'free' ? 'Free tier' : '—';
}

/** "5.6.1 → 5.6.2", with whichever end is known. */
export function describeVersions(upgrade: Pick<ClusterUpgrade, 'fromVersion' | 'toVersion'>): string {
	if (upgrade.fromVersion && upgrade.toVersion) { return `${upgrade.fromVersion} → ${upgrade.toVersion}`; }
	return upgrade.toVersion ? `→ ${upgrade.toVersion}` : (upgrade.fromVersion ?? '—');
}
