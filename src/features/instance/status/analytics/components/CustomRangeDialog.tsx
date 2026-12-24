import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Form } from '@/components/ui/form/Form';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { Input } from '@/components/ui/input';
import { toDateTimeLocalValue } from '@/lib/dateTimeLocal';
import { zodResolver } from '@hookform/resolvers/zod';
import type { RefObject } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { type CustomRange, isCustomRange, MAX_CUSTOM_RANGE_MS } from '../context/timePresets';

const MAX_DAYS = MAX_CUSTOM_RANGE_MS / (24 * 60 * 60_000);

/** Stops Chromium's year field at four digits. */
const DATE_TIME_MAX = '9999-12-31T23:59';

/** An end that has not come yet is fine: the charts draw up to now. A range that has not started has
 *  nothing to draw. */
const CustomRangeSchema = z.object({ start: z.string(), end: z.string() }).superRefine((values, ctx) => {
	// The input reports a half-typed date as an empty one, so "enter" has to read right for both.
	const start = Date.parse(values.start);
	const end = Date.parse(values.end);
	const refuse = (field: 'start' | 'end', message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
	if (Number.isNaN(start)) { refuse('start', 'Enter a start date and time.'); }
	if (Number.isNaN(end)) { refuse('end', 'Enter an end date and time.'); }
	if (Number.isNaN(start) || Number.isNaN(end)) { return; }
	if (start >= Date.now()) {
		refuse('start', 'The start has to be in the past.');
	} else if (end <= start) {
		refuse('end', 'The end has to be after the start.');
	} else if (end - start > MAX_CUSTOM_RANGE_MS) {
		refuse('end', `Pick an end within ${MAX_DAYS} days of the start.`);
	} else if (!isCustomRange(start, end)) {
		refuse('start', 'Check the year.');
	}
});

function toInputValue(ms: number): string {
	return toDateTimeLocalValue(new Date(ms)).slice(0, 'YYYY-MM-DDTHH:mm'.length);
}

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** What the fields hold when the dialog opens. */
	initialRange: CustomRange;
	onApply: (range: CustomRange) => void;
	/** Takes the focus when the dialog closes: the menu item that opened it is gone by then. */
	returnFocusRef: RefObject<HTMLElement | null>;
}

export function CustomRangeDialog({ open, onOpenChange, initialRange, onApply, returnFocusRef }: Props) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="lg:max-w-md"
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					returnFocusRef.current?.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle>Custom time range</DialogTitle>
					<DialogDescription>
						Pick up to {MAX_DAYS} days. Times are in your time zone,{' '}
						{Intl.DateTimeFormat().resolvedOptions().timeZone}. Auto-refresh stays off while a custom range is shown.
					</DialogDescription>
				</DialogHeader>
				<CustomRangeForm
					initialRange={initialRange}
					onApply={(range) => {
						onOpenChange(false);
						onApply(range);
					}}
				/>
			</DialogContent>
		</Dialog>
	);
}

/** Apart from the dialog so that it mounts on each opening, with that moment's range in the fields. */
function CustomRangeForm({ initialRange, onApply }: Pick<Props, 'initialRange' | 'onApply'>) {
	const form = useForm({
		resolver: zodResolver(CustomRangeSchema),
		defaultValues: { start: toInputValue(initialRange.startTime), end: toInputValue(initialRange.endTime) },
	});
	return (
		<Form {...form}>
			<form
				noValidate
				className="grid gap-4"
				onSubmit={form.handleSubmit(({ start, end }) =>
					onApply({ startTime: Date.parse(start), endTime: Date.parse(end) })
				)}
			>
				{([['start', 'Start'], ['end', 'End']] as const).map(([name, label]) => (
					<FormField
						key={name}
						control={form.control}
						name={name}
						render={({ field }) => (
							<FormItem>
								<FormLabel>{label} (local time)</FormLabel>
								<FormControl>
									<Input type="datetime-local" max={DATE_TIME_MAX} {...field} />
								</FormControl>
								<FormMessage />
							</FormItem>
						)}
					/>
				))}
				<DialogFooter>
					<DialogClose asChild>
						<Button type="button" variant="outline">Cancel</Button>
					</DialogClose>
					<Button type="submit" variant="submit">Show range</Button>
				</DialogFooter>
			</form>
		</Form>
	);
}
