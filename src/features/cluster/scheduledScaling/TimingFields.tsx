import { Button } from '@/components/ui/button';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormDescription } from '@/components/ui/form/FormDescription';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { Switch } from '@/components/ui/switch';
import { ScaleScheduleLimits } from '@/integrations/api/cluster/scaleSchedule';
import {
	formatZonedDateTime,
	formatZonedTimeOfDay,
	hoursToMs,
	resolveWallTime,
	WALL_TIME_MAX,
	WALL_TIME_MIN,
	WallTime,
	zonedWallTime,
} from '@/lib/zonedTime';
import { useId } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { DescribedRefusal } from './describeScheduleRefusal';
import { chosenInstant, ScheduleFormValues } from './scheduleDraft';

type ScaleDownValues = Pick<ScheduleFormValues, 'scaleDownAt' | 'scaleDownOccurrence'>;

export function ZoneLine({ timeZone, showUtc, onShowUtcChange }: {
	timeZone: string;
	showUtc: boolean;
	onShowUtcChange: (showUtc: boolean) => void;
}) {
	const switchId = useId();
	return (
		<div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
			<p>
				Time zone: <span className="font-medium">{timeZone}</span> (your device)
			</p>
			<div className="flex items-center gap-2">
				<Switch id={switchId} checked={showUtc} onCheckedChange={onShowUtcChange} />
				<label htmlFor={switchId}>Show in UTC</label>
			</div>
		</div>
	);
}

/** A refusal shown beside the control it concerns; `id` is what that control's `aria-describedby` points at. */
export function RefusalText({ id, refusal }: { id: string; refusal: DescribedRefusal | null | undefined }) {
	if (!refusal) { return null; }
	return <p id={id} className="text-destructive text-sm">{refusal.message}</p>;
}

/** Asks which of a repeated wall time's two instants is meant; renders nothing for any other wall time. */
export function OccurrenceChoice({ name, wall, timeZone }: {
	name: 'capacityOccurrence' | 'scaleDownOccurrence';
	wall: WallTime;
	timeZone: string;
}) {
	const form = useFormContext<ScheduleFormValues>();
	const labelId = useId();
	const resolved = resolveWallTime(wall, timeZone);
	if (resolved.kind !== 'repeated') { return null; }
	return (
		<FormField
			control={form.control}
			name={name}
			render={({ field }) => (
				<FormItem>
					<p id={labelId} className="text-sm font-medium">
						This time happens twice in {timeZone}, because the clocks go back. Which one do you mean?
					</p>
					<FormControl>
						<RadioGroup aria-labelledby={labelId} value={field.value} onValueChange={field.onChange}>
							{(['first', 'second'] as const).map((occurrence) => {
								const itemId = `${labelId}-${occurrence}`;
								return (
									<div key={occurrence} className="flex items-center gap-2 text-sm">
										<RadioGroupItem
											id={itemId}
											value={occurrence}
											ref={occurrence === 'first' ? field.ref : undefined}
										/>
										<label htmlFor={itemId}>
											{occurrence === 'first' ? 'First' : 'Second'}{' '}
											{formatZonedTimeOfDay(resolved[occurrence], timeZone)}
										</label>
									</div>
								);
							})}
						</RadioGroup>
					</FormControl>
					<FormMessage />
				</FormItem>
			)}
		/>
	);
}

export function CapacityNeededByField({ timeZone, refusal }: { timeZone: string; refusal: DescribedRefusal | null }) {
	const form = useFormContext<ScheduleFormValues>();
	const refusalId = useId();
	const wall = useWatch({ control: form.control, name: 'capacityNeededBy' });
	return (
		<>
			<FormField
				control={form.control}
				name="capacityNeededBy"
				render={({ field }) => (
					<FormItem>
						<FormLabel>Capacity needed by</FormLabel>
						<FormControl aria-describedby={refusal ? refusalId : undefined}>
							<Input type="datetime-local" min={WALL_TIME_MIN} max={WALL_TIME_MAX} className="w-fit" {...field} />
						</FormControl>
						<FormDescription>Choose when you need the extra capacity. This is the target time.</FormDescription>
						<FormMessage />
						<RefusalText id={refusalId} refusal={refusal} />
					</FormItem>
				)}
			/>
			<OccurrenceChoice name="capacityOccurrence" wall={wall} timeZone={timeZone} />
		</>
	);
}

const QUICK_PICKS = [
	{ label: '+1 day', hours: 24 },
	{ label: '+2 days', hours: 48 },
	{ label: '+1 week', hours: 168 },
] as const;

/**
 * "Start scaling down at", with the earliest start the gap allows and quick picks that count elapsed hours from the
 * capacity time. A pick that lands on a repeated wall time picks the occurrence it actually is.
 */
export function ScaleDownFields({ capacityInstant, limits, timeZone, displayZone, refusal }: {
	capacityInstant: number | undefined;
	limits: ScaleScheduleLimits;
	timeZone: string;
	displayZone: string;
	refusal: DescribedRefusal | null;
}) {
	const form = useFormContext<ScaleDownValues>();
	const refusalId = useId();
	const wall = useWatch({ control: form.control, name: 'scaleDownAt' });
	const earliest = capacityInstant === undefined
		? undefined
		: capacityInstant + hoursToMs(limits.minScaleDownGapHours);
	const pick = (instant: number) => {
		const picked = zonedWallTime(instant, timeZone);
		const resolved = resolveWallTime(picked, timeZone);
		form.setValue('scaleDownAt', picked, { shouldDirty: true, shouldValidate: true });
		form.setValue(
			'scaleDownOccurrence',
			resolved.kind === 'repeated' ? (instant === resolved.first ? 'first' : 'second') : '',
			{ shouldDirty: true },
		);
	};
	return (
		<div className="grid gap-3">
			<FormField
				control={form.control}
				name="scaleDownAt"
				render={({ field }) => (
					<FormItem>
						<FormLabel>Start scaling down at</FormLabel>
						<FormControl aria-describedby={refusal ? refusalId : undefined}>
							<Input type="datetime-local" min={WALL_TIME_MIN} max={WALL_TIME_MAX} className="w-fit" {...field} />
						</FormControl>
						{earliest !== undefined && (
							<FormDescription>
								Earliest scale-down start is {formatZonedDateTime(earliest, displayZone)}
							</FormDescription>
						)}
						<FormMessage />
						<RefusalText id={refusalId} refusal={refusal} />
					</FormItem>
				)}
			/>
			<OccurrenceChoice name="scaleDownOccurrence" wall={wall} timeZone={timeZone} />
			<div role="group" aria-label="Start scaling down after the capacity time" className="flex flex-wrap gap-2">
				{QUICK_PICKS.map(({ label, hours }) => {
					const at = capacityInstant === undefined ? undefined : capacityInstant + hoursToMs(hours);
					return (
						<Button
							key={label}
							type="button"
							variant="outline"
							size="sm"
							disabled={at === undefined || (earliest !== undefined && at < earliest)}
							onClick={() => at !== undefined && pick(at)}
						>
							{label}
						</Button>
					);
				})}
			</div>
		</div>
	);
}

/** The capacity instant the draft names now, or `undefined` until it names exactly one. */
export function useCapacityInstant(timeZone: string): number | undefined {
	const form = useFormContext<ScheduleFormValues>();
	const [wall, occurrence] = useWatch({ control: form.control, name: ['capacityNeededBy', 'capacityOccurrence'] });
	return chosenInstant(wall, occurrence, timeZone);
}
