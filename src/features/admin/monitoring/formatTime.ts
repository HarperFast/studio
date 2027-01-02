export function formatTime(value?: string | number | null): string {
	if (value == null) { return '—'; }
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}
