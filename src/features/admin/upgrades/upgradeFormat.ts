/** Upgrade windows and slots are set in UTC, so staff read every upgrade time in UTC. */
export function formatUtc(value?: string | number | null): string {
	if (value == null || value === '') { return '—'; }
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) { return String(value); }
	return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12` as `Dec 2026`; anything else as it came. */
export function formatMonth(month?: string | null): string {
	const [, year, monthNumber] = /^(\d{4})-(\d{2})$/.exec(month ?? '') ?? [];
	const name = MONTH_NAMES[Number(monthNumber) - 1];
	return year && name ? `${name} ${year}` : month || '—';
}

export function shiftMonth(month: string, by: number): string {
	const [year, monthNumber] = month.split('-').map(Number);
	const date = new Date(Date.UTC(year, monthNumber - 1 + by, 1));
	return date.toISOString().slice(0, 7);
}

export const WEEKDAYS: Record<number, string> = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday' };

export const formatHourUtc = (hour: number) => `${String(hour).padStart(2, '0')}:00 UTC`;

const ORDINALS: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th' };

export function describeSlot({ week, weekday, startHourUtc }: { week: number; weekday: number; startHourUtc: number }) {
	return `${ORDINALS[week] ?? `week ${week}`} ${WEEKDAYS[weekday] ?? `weekday ${weekday}`} of the month, ${
		formatHourUtc(startHourUtc)
	}`;
}

export const MODE_LABELS: Record<string, string> = {
	'off': 'Off',
	'dry-run': 'Dry run: plan only',
	'free': 'Free tier only',
	'standard': 'Free tier and standard track',
	'all': 'All tracks',
};

export const modeLabel = (mode: string) => (Object.hasOwn(MODE_LABELS, mode) ? MODE_LABELS[mode] : mode);

export const MODE_DESCRIPTIONS: Record<string, string> = {
	'off': 'Nothing automatic runs. Upgrades already started finish and their results are recorded.',
	'dry-run': 'Every cycle is planned and reported. Nothing is sent and nothing is started.',
	'free': "The free tier's rounds run live. Every other cycle is planned as a dry run.",
	'standard': 'The free tier and the standard track run live. The conservative track is planned as a dry run.',
	'all': 'The free tier and both tracks run live.',
};

/** The value a `datetime-local` input shows for `value`, in UTC like every other upgrade time. */
export function toUtcInput(value?: string | null): string {
	if (!value) { return ''; }
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 16);
}

/**
 * The time a `datetime-local` input holds, read as UTC. `badInput` is the input's `validity.badInput`: a half-typed
 * control reports an empty value, which must not read as "no time".
 */
export function fromUtcInput(value: string, badInput = false): { ok: true; iso: string | null } | { ok: false } {
	if (badInput) { return { ok: false }; }
	if (!value) { return { ok: true, iso: null }; }
	const ms = Date.parse(`${value.length === 16 ? `${value}:00` : value}Z`);
	return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(ms)
		? { ok: true, iso: new Date(ms).toISOString() }
		: { ok: false };
}
