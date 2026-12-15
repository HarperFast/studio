import { describe, expect, it } from 'vitest';
import { buildRegionRows } from './regionCapacity';
import {
	buildScheduleWrite,
	describeScheduleChanges,
	draftConflicts,
	draftDefaults,
	rebaseDraft,
	refineScaleDownDraft,
	refineScheduleDraft,
	sameSchedule,
	ScaleDownFormSchema,
	ScheduleFormSchema,
	ScheduleFormValues,
	scheduleHolds,
	ScheduleTimes,
	wallTimeFields,
	writeLanded,
} from './scheduleDraft';
import { clusterPlans, limits, lookup, planTypes, schedule } from './testFixtures';

const NEW_YORK = 'America/New_York';
const NOW = Date.parse('2027-02-10T12:00:00Z');
const { rows } = buildRegionRows(clusterPlans, lookup, planTypes);
const sources = { rows, lookup, timeZone: NEW_YORK };

function draft(overrides: Partial<ScheduleFormValues> = {}): ScheduleFormValues {
	return {
		...draftDefaults('create', null, sources),
		capacityNeededBy: '2027-02-16T09:00',
		afterBusyPeriod: 'scale-down',
		scaleDownAt: '2027-02-18T09:00',
		targets: [{ key: 'US East', regionId: 'us-lower' }, { key: 'oreg-racks', regionId: 'oreg-racks', quantity: 2 }],
		acknowledged: true,
		...overrides,
	};
}

function problems(values: ScheduleFormValues, saved: ScheduleTimes | null = null, now = NOW) {
	const result = ScheduleFormSchema.superRefine((v, ctx) =>
		refineScheduleDraft(v, ctx, { timeZone: NEW_YORK, limits, now, rows, saved })
	).safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(result.error.issues.map((issue) => [issue.path.join('.'), issue.message]));
}

describe('refineScheduleDraft', () => {
	it('accepts a complete draft', () => {
		expect(problems(draft())).toEqual({});
	});

	it('asks for the capacity time, what happens after, and the acknowledgement', () => {
		expect(problems(draft({ capacityNeededBy: '', afterBusyPeriod: '', acknowledged: false }))).toEqual({
			capacityNeededBy: 'Choose when you need the extra capacity.',
			afterBusyPeriod: 'Choose what happens after the busy period.',
			acknowledged: 'Confirm that you understand how the scale-up is billed.',
		});
	});

	it('holds the capacity time to the notice the limits ask for', () => {
		expect(problems(draft({ capacityNeededBy: '2027-02-11T06:00' }))).toEqual({
			capacityNeededBy: 'Choose a time at least 24 hours from now.',
		});
	});

	it('does not hold an edit to the notice again when the capacity time is left as it was', () => {
		const saved = { capacityNeededBy: '2027-02-11T11:00:00.000Z', scaleDownAt: null };
		expect(problems(draft({ capacityNeededBy: '2027-02-11T06:00', afterBusyPeriod: 'keep' }), saved)).toEqual({});
	});

	it('takes a saved time with seconds as unchanged while its wall time is', () => {
		const saved = { capacityNeededBy: '2027-02-11T11:00:30.000Z', scaleDownAt: null };
		expect(problems(draft({ capacityNeededBy: '2027-02-11T06:00', afterBusyPeriod: 'keep' }), saved)).toEqual({});
		expect(problems(draft({ capacityNeededBy: '2027-02-11T06:01', afterBusyPeriod: 'keep' }), saved)).toEqual({
			capacityNeededBy: 'Choose a time at least 24 hours from now.',
		});
	});

	it('takes a saved scale-down with seconds as unchanged too, so the gap is measured between the saved instants', () => {
		const saved = { capacityNeededBy: '2027-02-16T14:00:30.000Z', scaleDownAt: '2027-02-17T14:00:30.000Z' };
		expect(problems(draft({ scaleDownAt: '2027-02-17T09:00' }), saved)).toEqual({});
	});

	it('holds the scale-down to the gap the limits ask for', () => {
		expect(problems(draft({ scaleDownAt: '2027-02-17T08:59' }))).toEqual({
			scaleDownAt: 'Start scaling down at least 24 hours after the capacity is needed.',
		});
		expect(problems(draft({ scaleDownAt: '2027-02-17T09:00' }))).toEqual({});
	});

	// New York springs forward at 2:00 AM on 2027-03-14.
	it('rejects a wall time the clocks skip', () => {
		expect(problems(draft({ capacityNeededBy: '2027-03-14T02:30', afterBusyPeriod: 'keep' }))).toEqual({
			capacityNeededBy:
				"This time doesn't exist in America/New_York: the clocks go forward over it. Choose another time.",
		});
	});

	// New York falls back at 2:00 AM on 2027-11-07.
	it('asks which of a repeated wall time is meant', () => {
		expect(problems(draft({ capacityNeededBy: '2027-11-07T01:30', afterBusyPeriod: 'keep' }))).toEqual({
			capacityOccurrence:
				'This time happens twice in America/New_York: the clocks go back over it. Choose which one you mean.',
		});
		expect(
			problems(draft({ capacityNeededBy: '2027-11-07T01:30', capacityOccurrence: 'second', afterBusyPeriod: 'keep' })),
		).toEqual({});
	});

	it('refuses a draft in which nothing grows, and a region that shrinks', () => {
		expect(problems(draft({ targets: draftDefaults('create', null, sources).targets }))).toEqual({
			'targets.root': 'Increase the capacity of at least one region.',
		});
		expect(
			problems(draft({
				targets: [{ key: 'US East', regionId: 'us-lower' }, {
					key: 'oreg-racks',
					regionId: 'oreg-racks',
					quantity: 1,
				}],
			})),
		).toEqual({ 'targets.1.quantity': 'At least 2, the units it has now.' });
	});
});

describe('refineScaleDownDraft', () => {
	const check = (values: { scaleDownAt: string; scaleDownOccurrence: '' }, scaleDownAt: string | null) => {
		const result = ScaleDownFormSchema.superRefine((v, ctx) =>
			refineScaleDownDraft(v, ctx, {
				timeZone: 'UTC',
				limits,
				capacityNeededBy: '2027-02-11T12:00:30.000Z',
				scaleDownAt,
			})
		).safeParse(values);
		return result.success ? [] : result.error.issues.map((issue) => issue.message);
	};

	it('measures a pair saved exactly at the gap, with seconds, as saved while the field still shows it', () => {
		expect(check({ scaleDownAt: '2027-02-12T12:00', scaleDownOccurrence: '' }, '2027-02-12T12:00:30.000Z')).toEqual([]);
		expect(check({ scaleDownAt: '2027-02-12T12:00', scaleDownOccurrence: '' }, null)).toEqual([
			'Start scaling down at least 24 hours after the capacity is needed.',
		]);
	});
});

describe('buildScheduleWrite', () => {
	it('sends UTC instants and the full region plans', () => {
		expect(buildScheduleWrite(draft(), { timeZone: NEW_YORK, rows, saved: null, savedFields: null })).toEqual({
			capacityNeededBy: '2027-02-16T14:00:00.000Z',
			scaleDownAt: '2027-02-18T14:00:00.000Z',
			regionPlans: [
				{ planId: 'plan-standard', regionId: 'us-lower' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
			],
		});
	});

	it('sends the occurrence of a repeated wall time that was picked', () => {
		const values = draft({
			capacityNeededBy: '2027-11-07T01:30',
			capacityOccurrence: 'second',
			afterBusyPeriod: 'keep',
		});
		expect(buildScheduleWrite(values, { timeZone: NEW_YORK, rows, saved: null, savedFields: null })).toMatchObject({
			capacityNeededBy: '2027-11-07T06:30:00.000Z',
			scaleDownAt: null,
		});
	});

	it('sends a saved time it was not asked to change exactly as it was saved', () => {
		const saved = schedule({ capacityNeededBy: '2027-02-16T14:00:30.000Z' });
		const savedFields = draftDefaults('edit', saved, sources);
		const body = buildScheduleWrite({ ...savedFields, acknowledged: true }, {
			timeZone: NEW_YORK,
			rows,
			saved: { capacityNeededBy: saved.capacityNeededBy, scaleDownAt: saved.scaleDownAt },
			savedFields,
		});
		expect(body.capacityNeededBy).toBe('2027-02-16T14:00:30.000Z');
	});
});

describe('wallTimeFields', () => {
	it('opens a saved repeated time on the occurrence it is', () => {
		expect(wallTimeFields('2027-11-07T06:30:00Z', NEW_YORK)).toEqual({
			wall: '2027-11-07T01:30',
			occurrence: 'second',
		});
		expect(wallTimeFields('2027-11-07T05:30:00Z', NEW_YORK)).toEqual({ wall: '2027-11-07T01:30', occurrence: 'first' });
		expect(wallTimeFields(null, NEW_YORK)).toEqual({ wall: '', occurrence: '' });
	});
});

describe('draftDefaults', () => {
	it('opens an edit on the saved schedule', () => {
		expect(draftDefaults('edit', schedule({ scaleDownAt: null }), sources)).toEqual({
			capacityNeededBy: '2027-02-16T09:00',
			capacityOccurrence: '',
			afterBusyPeriod: 'keep',
			scaleDownAt: '',
			scaleDownOccurrence: '',
			targets: [{ key: 'US East', regionId: 'us-lower' }, { key: 'oreg-racks', regionId: 'oreg-racks', quantity: 2 }],
			acknowledged: false,
		});
	});
});

describe('scheduleHolds', () => {
	const sent = {
		capacityNeededBy: '2027-02-16T14:00:00.000Z',
		scaleDownAt: '2027-02-18T14:00:00.000Z',
		regionPlans: schedule().regionPlans,
	};

	it('confirms only a schedule holding exactly what was sent', () => {
		expect(scheduleHolds(schedule({ capacityNeededBy: '2027-02-16T14:00:00Z' }), sent)).toBe(true);
		expect(scheduleHolds(schedule({ scaleDownAt: null }), sent)).toBe(false);
		expect(scheduleHolds(schedule({ regionPlans: schedule().basePlans }), sent)).toBe(false);
		expect(scheduleHolds(null, sent)).toBe(false);
	});
});

describe('writeLanded', () => {
	const saved = schedule();
	const sameValues = {
		capacityNeededBy: saved.capacityNeededBy,
		scaleDownAt: saved.scaleDownAt,
		regionPlans: saved.regionPlans,
	};
	const moved = { ...sameValues, capacityNeededBy: '2027-02-16T16:00:00.000Z' };

	it('confirms an edit that changed something once the revision moved', () => {
		expect(writeLanded('edit', schedule({ revision: 8, capacityNeededBy: moved.capacityNeededBy }), moved, saved)).toBe(
			true,
		);
		expect(writeLanded('edit', schedule({ capacityNeededBy: moved.capacityNeededBy }), moved, saved)).toBe(false);
	});

	it('never confirms an edit that sent the values already saved: a moved revision may be a phase change', () => {
		expect(writeLanded('edit', schedule({ revision: 8, status: 'scale-up-due' }), sameValues, saved)).toBe(false);
	});

	it('confirms a re-plan only once the schedule no longer needs one', () => {
		const needsReplan = { attention: { kind: 'needs-replan', phase: null, message: '' } };
		const base = schedule(needsReplan);
		expect(writeLanded('replan', schedule({ ...needsReplan, revision: 8, status: 'scale-up-due' }), sameValues, base))
			.toBe(false);
		expect(writeLanded('replan', schedule({ revision: 8 }), sameValues, base)).toBe(true);
		expect(
			writeLanded(
				'replan',
				schedule({ revision: 8, status: 'failed', attention: { kind: 'failed', phase: 'scale-up', message: '' } }),
				sameValues,
				base,
			),
		).toBe(false);
	});

	it('confirms a create only as a new schedule still to run, even under the same id', () => {
		const finished = schedule({ status: 'cancelled' });
		expect(writeLanded('create', finished, sameValues, finished)).toBe(false);
		expect(
			writeLanded('create', schedule({ revision: 9, createdAt: '2027-02-10T12:00:00.000Z' }), sameValues, finished),
		)
			.toBe(true);
	});

	it('confirms a lost create only as one that returns to the capacity it was planned against', () => {
		const created = schedule({ revision: 9, createdAt: '2027-02-10T12:00:00.000Z' });
		expect(writeLanded('create', created, { ...sameValues, baseline: saved.basePlans }, null)).toBe(true);
		// Read back with the default unit left out, it is still the capacity that was sent.
		expect(
			writeLanded(
				'create',
				schedule({
					revision: 9,
					createdAt: '2027-02-10T12:00:00.000Z',
					basePlans: [saved.basePlans[0], { planId: 'plan-standard', regionId: 'oreg-racks' }],
				}),
				{
					...sameValues,
					baseline: [saved.basePlans[0], { planId: 'plan-standard', regionId: 'oreg-racks', quantity: 1 }],
				},
				null,
			),
		).toBe(true);
		expect(
			writeLanded(
				'create',
				created,
				{ ...sameValues, baseline: [{ planId: 'plan-standard', regionId: 'us-lower' }, saved.basePlans[1]] },
				null,
			),
		).toBe(false);
	});

	it('never confirms a write over a schedule someone else cancelled meanwhile', () => {
		const needsReplan = schedule({ attention: { kind: 'needs-replan', phase: null, message: '' } });
		expect(writeLanded('replan', schedule({ revision: 8, status: 'cancelled' }), sameValues, needsReplan)).toBe(false);
	});
});

describe('rebaseDraft', () => {
	it('keeps what the person changed and takes the newer read for the rest', () => {
		const oldDefaults = draftDefaults('edit', schedule(), sources);
		const newDefaults = draftDefaults('edit', schedule({ scaleDownAt: '2027-02-19T14:00:00.000Z' }), sources);
		const edited = { ...oldDefaults, capacityNeededBy: '2027-02-16T10:00', acknowledged: true };
		expect(rebaseDraft(edited, oldDefaults, newDefaults, rows)).toEqual({
			values: { ...newDefaults, capacityNeededBy: '2027-02-16T10:00', acknowledged: false },
			reset: [],
		});
	});

	// The cluster gained EU West ahead of the others and moved Racks to 3 units after the draft opened.
	const resized = buildRegionRows(
		[
			{ planId: 'plan-standard', regionId: 'eu-low' },
			{ planId: 'plan-standard', regionId: 'us-low' },
			{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 },
		],
		lookup,
		planTypes,
	).rows;

	it('moves each target with its region when the cluster gains one, and takes the new capacity where untouched', () => {
		const oldDefaults = draftDefaults('create', null, sources);
		const newDefaults = draftDefaults('create', null, { ...sources, rows: resized });
		const { values, reset } = rebaseDraft(draft({ acknowledged: true }), oldDefaults, newDefaults, resized);
		expect(values.targets).toEqual([
			{ key: 'EU West', regionId: 'eu-low' },
			{ key: 'US East', regionId: 'us-lower' },
			{ key: 'oreg-racks', regionId: 'oreg-racks', quantity: 3 },
		]);
		expect(values.capacityNeededBy).toBe('2027-02-16T09:00');
		expect(values.acknowledged).toBe(false);
		expect(reset).toEqual([]);
	});

	it('replaces a change the region can no longer take, and names it', () => {
		const oldDefaults = draftDefaults('create', null, sources);
		const newDefaults = draftDefaults('create', null, { ...sources, rows: resized });
		const { values, reset } = rebaseDraft(
			draft({
				targets: [{ key: 'US East', regionId: 'us-low' }, { key: 'oreg-racks', regionId: 'oreg-racks', quantity: 2 }],
			}),
			{ ...oldDefaults, targets: [oldDefaults.targets[0], { ...oldDefaults.targets[1], quantity: 1 }] },
			newDefaults,
			resized,
		);
		expect(values.targets[2]).toEqual({ key: 'oreg-racks', regionId: 'oreg-racks', quantity: 3 });
		expect(reset.map((row) => row.key)).toEqual(['oreg-racks']);
	});

	it('drops the target of a region the cluster no longer runs', () => {
		const usOnly = buildRegionRows([clusterPlans[0]], lookup, planTypes).rows;
		const { values } = rebaseDraft(
			draft(),
			draftDefaults('create', null, sources),
			draftDefaults('create', null, { ...sources, rows: usOnly }),
			usOnly,
		);
		expect(values.targets).toEqual([{ key: 'US East', regionId: 'us-lower' }]);
	});
});

describe('sameSchedule', () => {
	it('tells a replacement under the same id apart by when it was created', () => {
		expect(sameSchedule(schedule(), schedule({ revision: 9, createdAt: '2027-02-10T12:00:00.000Z' }))).toBe(false);
	});

	it('reads one creation time written two ways as one schedule', () => {
		expect(sameSchedule(schedule({ createdAt: '2027-02-01T00:00:00Z' }), schedule())).toBe(true);
	});

	it('can only go by the id when the reads carry no creation time', () => {
		expect(sameSchedule(schedule({ createdAt: null }), schedule({ createdAt: null, revision: 9 }))).toBe(true);
		expect(sameSchedule(schedule({ createdAt: null }), schedule())).toBe(false);
	});
});

describe('draftConflicts', () => {
	it('names what both the person and the newer read changed, each its own way', () => {
		const oldDefaults = draftDefaults('edit', schedule(), sources);
		const newDefaults = draftDefaults('edit', schedule({ capacityNeededBy: '2027-02-16T15:00:00.000Z' }), sources);
		expect(draftConflicts({ ...oldDefaults, capacityNeededBy: '2027-02-16T11:00' }, oldDefaults, newDefaults, rows))
			.toEqual(['the capacity time']);
		expect(draftConflicts({ ...oldDefaults, capacityNeededBy: '2027-02-16T10:00' }, oldDefaults, newDefaults, rows))
			.toEqual([]);
		expect(draftConflicts(oldDefaults, oldDefaults, newDefaults, rows)).toEqual([]);
	});
});

describe('describeScheduleChanges', () => {
	it('lists what moved between two reads', () => {
		expect(describeScheduleChanges(
			schedule(),
			schedule({
				revision: 8,
				status: 'scale-up-due',
				scaleDownAt: null,
				regions: [{ regionId: 'us-low', region: 'US East', before: 2, target: 6, after: 2 }],
			}),
			'UTC',
		)).toEqual([
			'Status: Scheduled → Waiting to start',
			'Planned scale-down start: Thu, Feb 18, 2027, 2:00 PM (UTC+00:00) → none',
			'Capacity after scale-up in US East: 4 instances → 6 instances',
		]);
		expect(describeScheduleChanges(schedule(), null, 'UTC')).toEqual(['The schedule was cancelled or removed.']);
	});
});
