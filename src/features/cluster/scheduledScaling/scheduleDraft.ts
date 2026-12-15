import { MAX_REGION_PLAN_QUANTITY, RegionLookup } from '@/features/clusters/upsert/lib/regionLookup';
import {
	ScaleSchedule,
	ScaleScheduleLimits,
	ScaleScheduleRead,
	ScheduledRegionPlan,
} from '@/integrations/api/cluster/scaleSchedule';
import { pluralize } from '@/lib/pluralize';
import { formatZonedDateTime, hoursToMs, resolveWallTime, WallTime, zonedWallTime } from '@/lib/zonedTime';
import { z } from 'zod';
import {
	atLeastCurrent,
	currentTarget,
	regionPlansFor,
	RegionRow,
	RegionTarget,
	targetInstances,
	targetsFromPlans,
} from './regionCapacity';
import { isScheduleOver, statusHeader } from './scheduleText';

export type ScheduleFormMode = 'create' | 'edit' | 'replan';

export const ScheduleFormSchema = z.object({
	capacityNeededBy: z.string(),
	capacityOccurrence: z.enum(['', 'first', 'second']),
	afterBusyPeriod: z.enum(['', 'scale-down', 'keep']),
	scaleDownAt: z.string(),
	scaleDownOccurrence: z.enum(['', 'first', 'second']),
	targets: z.array(z.object({ key: z.string(), regionId: z.string(), quantity: z.number().optional() })),
	acknowledged: z.boolean(),
});

export type ScheduleFormValues = z.infer<typeof ScheduleFormSchema>;
type Occurrence = ScheduleFormValues['capacityOccurrence'];

export interface ScheduleTimes {
	capacityNeededBy: string;
	scaleDownAt: string | null;
}

interface ScheduleWriteBody extends ScheduleTimes {
	regionPlans: ScheduledRegionPlan[];
	/** A create's: the cluster's plans it was planned against, which the schedule returns to. */
	baseline?: ScheduledRegionPlan[];
}

/** The instant a wall time names in the zone, once a repeated one has its occurrence picked; else `undefined`. */
export function chosenInstant(wall: WallTime, occurrence: Occurrence, timeZone: string): number | undefined {
	const resolved = resolveWallTime(wall, timeZone);
	if (resolved.kind === 'exact') { return resolved.instant; }
	if (resolved.kind === 'repeated' && occurrence) {
		return occurrence === 'first' ? resolved.first : resolved.second;
	}
	return undefined;
}

/** A saved instant as the form shows it: its wall time in the zone and, for a repeated one, which occurrence it is. */
export function wallTimeFields(instant: string | null, timeZone: string): { wall: WallTime; occurrence: Occurrence } {
	const at = instant ? Date.parse(instant) : Number.NaN;
	if (!Number.isFinite(at)) { return { wall: '', occurrence: '' }; }
	const wall = zonedWallTime(at, timeZone);
	const resolved = resolveWallTime(wall, timeZone);
	if (resolved.kind !== 'repeated') { return { wall, occurrence: '' }; }
	return { wall, occurrence: Math.abs(at - resolved.first) <= Math.abs(at - resolved.second) ? 'first' : 'second' };
}

/**
 * The saved capacity instant while the form still shows it unchanged: the input holds minutes, the saved time may
 * carry seconds, and the notice, the earliest scale-down and the quick picks count from the instant itself.
 */
export function savedInstantWhileUnchanged(
	values: Pick<ScheduleFormValues, 'capacityNeededBy' | 'capacityOccurrence'>,
	saved: ScheduleTimes | null,
	timeZone: string,
): number | undefined {
	if (!saved) { return undefined; }
	const fields = wallTimeFields(saved.capacityNeededBy, timeZone);
	return fields.wall === values.capacityNeededBy && fields.occurrence === values.capacityOccurrence
		? Date.parse(saved.capacityNeededBy)
		: undefined;
}

interface DraftSources {
	rows: readonly RegionRow[];
	lookup: RegionLookup;
	timeZone: string;
}

export function draftDefaults(
	mode: ScheduleFormMode,
	schedule: ScaleSchedule | null,
	{ rows, lookup, timeZone }: DraftSources,
): ScheduleFormValues {
	if (mode === 'create' || !schedule) {
		return {
			capacityNeededBy: '',
			capacityOccurrence: '',
			afterBusyPeriod: '',
			scaleDownAt: '',
			scaleDownOccurrence: '',
			targets: rows.map(currentTarget),
			acknowledged: false,
		};
	}
	const capacity = wallTimeFields(schedule.capacityNeededBy, timeZone);
	const scaleDown = wallTimeFields(schedule.scaleDownAt, timeZone);
	const planned = targetsFromPlans(rows, schedule.regionPlans, lookup);
	return {
		capacityNeededBy: capacity.wall,
		capacityOccurrence: capacity.occurrence,
		afterBusyPeriod: schedule.scaleDownAt ? 'scale-down' : 'keep',
		scaleDownAt: scaleDown.wall,
		scaleDownOccurrence: scaleDown.occurrence,
		targets: mode === 'replan' ? atLeastCurrent(rows, planned) : planned,
		acknowledged: false,
	};
}

export interface DraftRules {
	timeZone: string;
	limits: ScaleScheduleLimits;
	now: number;
	rows: readonly RegionRow[];
	/** The saved schedule being edited: a capacity time left as it was is not held to the notice again. */
	saved: ScheduleTimes | null;
}

function checkWallTime(
	ctx: z.RefinementCtx,
	wall: WallTime,
	occurrence: Occurrence,
	field: 'capacityNeededBy' | 'scaleDownAt',
	occurrenceField: 'capacityOccurrence' | 'scaleDownOccurrence',
	{ timeZone }: { timeZone: string },
	missing: string,
): number | undefined {
	if (!wall) {
		ctx.addIssue({ code: 'custom', path: [field], message: missing });
		return undefined;
	}
	const resolved = resolveWallTime(wall, timeZone);
	if (resolved.kind === 'invalid') {
		ctx.addIssue({ code: 'custom', path: [field], message: 'Enter a complete date and time.' });
		return undefined;
	}
	if (resolved.kind === 'gap') {
		ctx.addIssue({
			code: 'custom',
			path: [field],
			message: `This time doesn't exist in ${timeZone}: the clocks go forward over it. Choose another time.`,
		});
		return undefined;
	}
	if (resolved.kind === 'repeated' && !occurrence) {
		ctx.addIssue({
			code: 'custom',
			path: [occurrenceField],
			message: `This time happens twice in ${timeZone}: the clocks go back over it. Choose which one you mean.`,
		});
		return undefined;
	}
	return chosenInstant(wall, occurrence, timeZone);
}

/** The form's own checks. The control plane enforces the same rules when it saves; these say so before sending. */
export function refineScheduleDraft(values: ScheduleFormValues, ctx: z.RefinementCtx, rules: DraftRules): void {
	const { limits, now, rows, saved } = rules;
	const capacity = checkWallTime(
		ctx,
		values.capacityNeededBy,
		values.capacityOccurrence,
		'capacityNeededBy',
		'capacityOccurrence',
		rules,
		'Choose when you need the extra capacity.',
	);
	const savedCapacity = savedInstantWhileUnchanged(values, saved, rules.timeZone);
	if (capacity !== undefined && savedCapacity === undefined && capacity < now + hoursToMs(limits.minNoticeHours)) {
		ctx.addIssue({
			code: 'custom',
			path: ['capacityNeededBy'],
			message: `Choose a time at least ${pluralize(limits.minNoticeHours, 'hour', 'hours')} from now.`,
		});
	}
	if (!values.afterBusyPeriod) {
		ctx.addIssue({ code: 'custom', path: ['afterBusyPeriod'], message: 'Choose what happens after the busy period.' });
	} else if (values.afterBusyPeriod === 'scale-down') {
		const scaleDown = checkWallTime(
			ctx,
			values.scaleDownAt,
			values.scaleDownOccurrence,
			'scaleDownAt',
			'scaleDownOccurrence',
			rules,
			'Choose when to start scaling down.',
		);
		const from = savedCapacity ?? capacity;
		const until = savedInstantWhileUnchanged(
			{ capacityNeededBy: values.scaleDownAt, capacityOccurrence: values.scaleDownOccurrence },
			saved?.scaleDownAt ? { capacityNeededBy: saved.scaleDownAt, scaleDownAt: null } : null,
			rules.timeZone,
		) ?? scaleDown;
		if (until !== undefined && from !== undefined && until < from + hoursToMs(limits.minScaleDownGapHours)) {
			ctx.addIssue({
				code: 'custom',
				path: ['scaleDownAt'],
				message: `Start scaling down at least ${
					pluralize(limits.minScaleDownGapHours, 'hour', 'hours')
				} after the capacity is needed.`,
			});
		}
	}
	let grows = false;
	rows.forEach((row, index) => {
		const target = values.targets[index];
		if (row.kind === 'organization') {
			const quantity = target?.quantity;
			const message = typeof quantity !== 'number' || !Number.isInteger(quantity)
				? 'Enter a whole number of units.'
				: quantity < (row.currentQuantity ?? 1)
				? `At least ${row.currentQuantity}, the units it has now.`
				: quantity > MAX_REGION_PLAN_QUANTITY
				? `At most ${MAX_REGION_PLAN_QUANTITY}.`
				: undefined;
			if (message) {
				ctx.addIssue({ code: 'custom', path: ['targets', index, 'quantity'], message });
				return;
			}
		} else if (targetInstances(row, target) === undefined) {
			ctx.addIssue({ code: 'custom', path: ['targets', index, 'regionId'], message: 'Choose a tier.' });
			return;
		}
		if ((targetInstances(row, target) ?? 0) > row.currentInstances) {
			grows = true;
		}
	});
	if (!grows && rows.length) {
		ctx.addIssue({
			code: 'custom',
			path: ['targets', 'root'],
			message: 'Increase the capacity of at least one region.',
		});
	}
	if (!values.acknowledged) {
		ctx.addIssue({
			code: 'custom',
			path: ['acknowledged'],
			message: 'Confirm that you understand how the scale-up is billed.',
		});
	}
}

export const ScaleDownFormSchema = ScheduleFormSchema.pick({ scaleDownAt: true, scaleDownOccurrence: true });
export type ScaleDownFormValues = z.infer<typeof ScaleDownFormSchema>;

/** The scale-down dialog's checks: one time, at least the gap after the saved capacity time. */
export function refineScaleDownDraft(
	values: ScaleDownFormValues,
	ctx: z.RefinementCtx,
	{ timeZone, limits, capacityNeededBy, scaleDownAt }: {
		timeZone: string;
		limits: ScaleScheduleLimits;
		capacityNeededBy: string;
		/** The scale-down the dialog opened on: measured as saved while its field still shows it. */
		scaleDownAt: string | null;
	},
): void {
	const chosen = checkWallTime(
		ctx,
		values.scaleDownAt,
		values.scaleDownOccurrence,
		'scaleDownAt',
		'scaleDownOccurrence',
		{ timeZone },
		'Choose when to start scaling down.',
	);
	const scaleDown = chosen === undefined ? undefined : savedInstantWhileUnchanged(
		{ capacityNeededBy: values.scaleDownAt, capacityOccurrence: values.scaleDownOccurrence },
		scaleDownAt ? { capacityNeededBy: scaleDownAt, scaleDownAt: null } : null,
		timeZone,
	) ?? chosen;
	if (scaleDown !== undefined && scaleDown < Date.parse(capacityNeededBy) + hoursToMs(limits.minScaleDownGapHours)) {
		ctx.addIssue({
			code: 'custom',
			path: ['scaleDownAt'],
			message: `Start scaling down at least ${
				pluralize(limits.minScaleDownGapHours, 'hour', 'hours')
			} after the capacity is needed.`,
		});
	}
}

/** A quick pick, kept so the exact instant it named is sent while the field still shows it. */
export interface PickedTime {
	wall: WallTime;
	occurrence: Occurrence;
	instant: number;
}

interface OutgoingSources {
	timeZone: string;
	saved: ScheduleTimes | null;
	savedFields: ScheduleFormValues | null;
	picked?: PickedTime | null;
}

/** The instant a time field sends: a pick it still shows, else the saved instant it still shows, else its wall time. */
export function outgoingInstant(
	wall: WallTime,
	occurrence: Occurrence,
	timeZone: string,
	saved?: { wall: WallTime; occurrence: Occurrence; instant: string | null } | null,
	picked?: PickedTime | null,
): number | undefined {
	if (picked && picked.wall === wall && picked.occurrence === occurrence) { return picked.instant; }
	if (saved?.instant && saved.wall === wall && saved.occurrence === occurrence) { return Date.parse(saved.instant); }
	return chosenInstant(wall, occurrence, timeZone);
}

/** The instants the form would send now; the review shows exactly these. */
export function outgoingTimes(
	values: ScheduleFormValues,
	{ timeZone, saved, savedFields, picked }: OutgoingSources,
): { capacity: number | undefined; scaleDown: number | undefined | null } {
	const capacity = outgoingInstant(
		values.capacityNeededBy,
		values.capacityOccurrence,
		timeZone,
		savedFields && {
			wall: savedFields.capacityNeededBy,
			occurrence: savedFields.capacityOccurrence,
			instant: saved?.capacityNeededBy ?? null,
		},
	);
	const scaleDown = values.afterBusyPeriod === 'scale-down'
		? outgoingInstant(
			values.scaleDownAt,
			values.scaleDownOccurrence,
			timeZone,
			savedFields && {
				wall: savedFields.scaleDownAt,
				occurrence: savedFields.scaleDownOccurrence,
				instant: saved?.scaleDownAt ?? null,
			},
			picked,
		)
		: null;
	return { capacity, scaleDown };
}

/**
 * What the form sends: UTC instants and the full region plans. A time left as it was sends the saved instant itself,
 * so an edit to capacity alone never moves it (a minute-precision input would drop its seconds).
 */
export function buildScheduleWrite(
	values: ScheduleFormValues,
	{ rows, ...sources }: OutgoingSources & { rows: readonly RegionRow[] },
): ScheduleWriteBody {
	const { capacity, scaleDown } = outgoingTimes(values, sources);
	if (capacity === undefined || scaleDown === undefined) {
		throw new Error('The schedule draft has a time that names no single instant.');
	}
	return {
		capacityNeededBy: new Date(capacity).toISOString(),
		scaleDownAt: scaleDown === null ? null : new Date(scaleDown).toISOString(),
		regionPlans: regionPlansFor(rows, values.targets),
	};
}

export function sameInstant(a: string | null, b: string | null): boolean {
	if (!a || !b) { return !a && !b; }
	return Date.parse(a) === Date.parse(b);
}

function planKey(plan: ScheduledRegionPlan): string {
	return `${plan.regionId}\u0000${plan.planId}\u0000${plan.quantity ?? ''}`;
}

export function samePlans(a: readonly ScheduledRegionPlan[], b: readonly ScheduledRegionPlan[]): boolean {
	const left = a.map(planKey).sort();
	const right = b.map(planKey).sort();
	return left.length === right.length && left.every((key, index) => key === right[index]);
}

/** Whether a schedule read back holds exactly what a write sent: the only proof an unanswered write landed. */
export function scheduleHolds(schedule: ScaleSchedule | null, sent: ScheduleWriteBody): boolean {
	return !!schedule
		&& sameInstant(schedule.capacityNeededBy, sent.capacityNeededBy)
		&& sameInstant(schedule.scaleDownAt, sent.scaleDownAt)
		&& samePlans(schedule.regionPlans, sent.regionPlans);
}

/**
 * The same schedule: the id is the cluster's, so a replacement keeps it, and the creation time tells them apart. A
 * read without one can only be told apart by id.
 */
export function sameSchedule(a: ScaleSchedule | null | undefined, b: ScaleSchedule | null | undefined): boolean {
	return !!a && !!b && a.id === b.id && sameInstant(a.createdAt, b.createdAt);
}

/**
 * Whether a schedule read after an unanswered write shows that write landed. A create counts only as a new schedule
 * that returns to the capacity it was planned against. An edit counts only when it changed something and the revision
 * moved: the same values at a moved revision can be a phase change. A re-plan counts once the schedule reports nothing
 * wrong, which is its own effect.
 */
export function writeLanded(
	mode: ScheduleFormMode,
	read: ScaleSchedule | null,
	sent: ScheduleWriteBody,
	base: ScaleSchedule | null,
): boolean {
	if (!read || !scheduleHolds(read, sent)) { return false; }
	if (isScheduleOver(read.status)) { return false; }
	if (mode === 'create') {
		return !sameSchedule(read, base) && (!sent.baseline || samePlans(read.basePlans, sent.baseline));
	}
	if (!base || !sameSchedule(read, base) || read.revision === base.revision) { return false; }
	return mode === 'replan' ? read.attention === null : !scheduleHolds(base, sent);
}

/** Whether a read still shows the schedule a write was made against, untouched. */
export function stillAt(read: ScaleScheduleRead, base: ScaleSchedule | null): boolean {
	if (!base) { return read.schedule === null; }
	return sameSchedule(read.schedule, base) && read.schedule!.revision === base.revision;
}

/** What changed between two reads of a schedule, as lines a person can check. */
export function describeScheduleChanges(
	before: ScaleSchedule | null,
	after: ScaleSchedule | null,
	timeZone: string,
): string[] {
	if (!after) { return ['The schedule was cancelled or removed.']; }
	if (!before || !sameSchedule(before, after)) { return ['This cluster now has a different scaling schedule.']; }
	const time = (value: string | null) => (value ? formatZonedDateTime(value, timeZone) : 'none');
	const changes: string[] = [];
	if (before.status !== after.status) {
		changes.push(`Status: ${statusHeader(before.status)} → ${statusHeader(after.status)}`);
	}
	if (!sameInstant(before.capacityNeededBy, after.capacityNeededBy)) {
		changes.push(`Capacity needed by: ${time(before.capacityNeededBy)} → ${time(after.capacityNeededBy)}`);
	}
	if (!sameInstant(before.scaleDownAt, after.scaleDownAt)) {
		changes.push(`Planned scale-down start: ${time(before.scaleDownAt)} → ${time(after.scaleDownAt)}`);
	}
	for (const region of after.regions) {
		const previous = before.regions.find((candidate) => candidate.regionId === region.regionId);
		if (previous && previous.target !== region.target) {
			changes.push(
				`Capacity after scale-up in ${region.region}: ${pluralize(previous.target, 'instance', 'instances')} → ${
					pluralize(region.target, 'instance', 'instances')
				}`,
			);
		}
	}
	if (!changes.length && !samePlans(before.regionPlans, after.regionPlans)) {
		changes.push('The planned capacity changed.');
	}
	return changes.length ? changes : ['Its details were saved again.'];
}

const targetFor = (values: ScheduleFormValues, key: string) => values.targets.find((target) => target.key === key);

/** What both the person and the newer read changed, each its own way: kept as the person's, and named for review. */
export function draftConflicts(
	draft: ScheduleFormValues,
	oldDefaults: ScheduleFormValues,
	newDefaults: ScheduleFormValues,
	rows: readonly RegionRow[],
): string[] {
	const differs = (a: unknown[], b: unknown[]) => a.some((value, index) => value !== b[index]);
	const capacity = (values: ScheduleFormValues) => [values.capacityNeededBy, values.capacityOccurrence];
	const scaleDown = (values: ScheduleFormValues) => [
		values.afterBusyPeriod,
		values.scaleDownAt,
		values.scaleDownOccurrence,
	];
	const both = (pick: (values: ScheduleFormValues) => unknown[]) =>
		differs(pick(draft), pick(oldDefaults)) && differs(pick(newDefaults), pick(oldDefaults))
		&& differs(pick(draft), pick(newDefaults));
	const conflicts: string[] = [];
	if (both(capacity)) { conflicts.push('the capacity time'); }
	if (both(scaleDown)) { conflicts.push('the scale-down'); }
	for (const row of rows) {
		const target = (values: ScheduleFormValues) => [
			targetFor(values, row.key)?.regionId,
			targetFor(values, row.key)?.quantity,
		];
		if (both(target)) { conflicts.push(`the capacity in ${row.name}`); }
	}
	return conflicts;
}

function sameTarget(a: RegionTarget | undefined, b: RegionTarget | undefined): boolean {
	return a?.regionId === b?.regionId && a?.quantity === b?.quantity;
}

/**
 * The draft moved onto a newer read of the schedule, of the cluster's capacity, or of both: what the person changed
 * stays theirs, and everything they left as it was takes the newer value, so saving can't silently undo someone else's
 * change. A target goes with its region, not its position, since the cluster may have gained or lost one; a changed
 * one the region can no longer take (a tier it no longer offers, or less than it runs now) takes the newer value, and
 * its region is named in `reset`. `newDefaults` are for `rows`. The acknowledgement starts over.
 */
export function rebaseDraft(
	draft: ScheduleFormValues,
	oldDefaults: ScheduleFormValues,
	newDefaults: ScheduleFormValues,
	rows: readonly RegionRow[],
): { values: ScheduleFormValues; reset: string[] } {
	const capacityUntouched = draft.capacityNeededBy === oldDefaults.capacityNeededBy
		&& draft.capacityOccurrence === oldDefaults.capacityOccurrence;
	const scaleDownUntouched = draft.afterBusyPeriod === oldDefaults.afterBusyPeriod
		&& draft.scaleDownAt === oldDefaults.scaleDownAt
		&& draft.scaleDownOccurrence === oldDefaults.scaleDownOccurrence;
	const reset: string[] = [];
	const targets = rows.map((row, index) => {
		const next = newDefaults.targets[index] ?? currentTarget(row);
		const mine = targetFor(draft, row.key);
		if (!mine || sameTarget(mine, targetFor(oldDefaults, row.key))) { return next; }
		const instances = targetInstances(row, mine);
		if (instances === undefined || instances < row.currentInstances) {
			reset.push(row.name);
			return next;
		}
		return mine;
	});
	return {
		values: {
			capacityNeededBy: capacityUntouched ? newDefaults.capacityNeededBy : draft.capacityNeededBy,
			capacityOccurrence: capacityUntouched ? newDefaults.capacityOccurrence : draft.capacityOccurrence,
			afterBusyPeriod: scaleDownUntouched ? newDefaults.afterBusyPeriod : draft.afterBusyPeriod,
			scaleDownAt: scaleDownUntouched ? newDefaults.scaleDownAt : draft.scaleDownAt,
			scaleDownOccurrence: scaleDownUntouched ? newDefaults.scaleDownOccurrence : draft.scaleDownOccurrence,
			targets,
			acknowledged: false,
		},
		reset,
	};
}
