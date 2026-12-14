import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatHourUtc, WEEKDAYS } from '@/features/admin/upgrades/upgradeFormat';
import { useId } from 'react';

export interface SlotDraft {
	week: number;
	weekday: number;
	startHourUtc: number;
}

/**
 * The hours a slot may start at: the window's from the settings in force. Central manager checks again on save, so a
 * window changed meanwhile is refused there and shown as sent; an hour already set outside it stays choosable.
 */
export function slotHours(window: { start?: unknown; end?: unknown }, current?: number): number[] {
	const hour = (value: unknown, fallback: number) =>
		typeof value === 'number' && Number.isInteger(value) ? Math.min(24, Math.max(0, value)) : fallback;
	const start = hour(window.start, 0);
	const end = hour(window.end, 24);
	const hours = Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index);
	return current === undefined || hours.includes(current) ? hours : [...hours, current].sort((a, b) => a - b);
}

export function SlotFields({ draft, onChange, hours, weeks }: {
	draft: SlotDraft;
	onChange: (draft: SlotDraft) => void;
	hours: number[];
	weeks: readonly number[];
}) {
	const id = useId();
	const field = (name: keyof SlotDraft, label: string, options: Array<[number, string]>) => (
		<div className="flex flex-col gap-2">
			<Label htmlFor={`${id}-${name}`}>{label}</Label>
			<Select value={String(draft[name])} onValueChange={(value) => onChange({ ...draft, [name]: Number(value) })}>
				<SelectTrigger id={`${id}-${name}`} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map(([value, text]) => <SelectItem key={value} value={String(value)}>{text}</SelectItem>)}
				</SelectContent>
			</Select>
		</div>
	);
	return (
		<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
			{field('week', 'Week of the month', weeks.map((week) => [week, `Week ${week}`]))}
			{field('weekday', 'Stage weekday', [1, 2, 3, 4].map((weekday) => [weekday, WEEKDAYS[weekday]]))}
			{field('startHourUtc', 'Stage start (UTC)', hours.map((hour) => [hour, formatHourUtc(hour)]))}
		</div>
	);
}
