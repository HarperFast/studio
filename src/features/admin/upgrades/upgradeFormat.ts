/** Upgrades are planned in UTC (the window is 15:00 to 23:00 UTC), so staff read every upgrade time in UTC. */
export function formatUtc(value?: string | number | null): string {
	if (value == null || value === '') { return '—'; }
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) { return String(value); }
	return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** `YYYY-MM` moved by whole months. */
export function shiftMonth(month: string, by: number): string {
	const [year, monthNumber] = month.split('-').map(Number);
	const date = new Date(Date.UTC(year, monthNumber - 1 + by, 1));
	return date.toISOString().slice(0, 7);
}

export const WEEKDAYS: Record<number, string> = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday' };

const ORDINALS: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th' };

export const formatHourUtc = (hour: number) => `${String(hour).padStart(2, '0')}:00 UTC`;

/** A slot as central manager defines it: the stage day is the `week`-th `weekday` of the month at `startHourUtc`. */
export function describeSlot({ week, weekday, startHourUtc }: { week: number; weekday: number; startHourUtc: number }) {
	return `${ORDINALS[week] ?? `week ${week}`} ${WEEKDAYS[weekday] ?? `weekday ${weekday}`}, ${
		formatHourUtc(startHourUtc)
	}`;
}

export const MODE_DESCRIPTIONS: Record<string, string> = {
	'off': 'Nothing automatic runs. Upgrades already started finish and their results are recorded.',
	'dry-run': 'Every cycle is planned and reported. Nothing is sent and nothing is started.',
	'free': "The free tier's rounds run live. Every other cycle is planned as a dry run.",
	'standard': 'The free tier and the standard track run live. The conservative track is planned as a dry run.',
	'all': 'The free tier and both tracks run live.',
};
