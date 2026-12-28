import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Form } from '@/components/ui/form/Form';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { fetchClusterRecord, getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { regionCohortKey, RegionLookup } from '@/features/clusters/upsert/lib/regionLookup';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { ScaleScheduleLimits, ScaleScheduleRead } from '@/integrations/api/cluster/scaleSchedule';
import { UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { pluralize } from '@/lib/pluralize';
import { formatZonedDateTime, hoursToMs } from '@/lib/zonedTime';
import { describeError } from '@/react-query/queryClient';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlertIcon } from 'lucide-react';
import { ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { FieldErrors, FieldPath, useForm, useWatch } from 'react-hook-form';
import { DescribedRefusal, describeScheduleRefusal } from './describeScheduleRefusal';
import { readScheduleNow, useScaleScheduleWrite } from './queries';
import { formatRate, monthlyRate } from './rates';
import {
	buildRegionRows,
	changedFirstOrder,
	currentRegionPlans,
	describeCapacityChanges,
	regionPlansFor,
	RegionRow,
	sameSizeTierLabel,
	targetInstances,
	unplacedPlans,
} from './regionCapacity';
import { RegionTargets } from './RegionTargets';
import {
	buildScheduleWrite,
	describeScheduleChanges,
	draftConflicts,
	draftDefaults,
	DraftRules,
	outgoingTimes,
	PickedTime,
	rebaseDraft,
	refineScheduleDraft,
	samePlans,
	sameSchedule,
	ScheduleFormMode,
	ScheduleFormSchema,
	ScheduleFormValues,
	ScheduleTimes,
	stillAt,
	writeLanded,
} from './scheduleDraft';
import { billingRule, isScheduleOver, KEEP_CAPACITY_TEXT, SCHEDULED_SCALING_BILLING } from './scheduleText';
import { settleScheduleWrite } from './scheduleWrites';
import { CapacityNeededByField, RefusalText, ScaleDownFields } from './TimingFields';

const TITLES: Record<ScheduleFormMode, string> = {
	create: 'Schedule a scale-up',
	edit: 'Edit schedule',
	replan: 'Re-plan scale-up',
};
const SUBMIT_LABELS: Record<ScheduleFormMode, string> = {
	create: 'Schedule a scale-up',
	edit: 'Save schedule',
	replan: 'Save new plan',
};

const LEAD_MOVED_TEXT =
	'When scaling and billing start has changed since you checked it. Check it, then confirm again.';

type ClusterRegions = ReturnType<typeof buildRegionRows>;

type Outcome =
	/** The draft was moved onto a newer read of the schedule, or of the cluster's capacity, for the person to review. */
	| {
		kind: 'stale';
		about: 'schedule' | 'capacity';
		changes: string[];
		conflicts: string[];
		/** Regions whose changed target the newer read no longer takes. */
		reset: string[];
		unanswered: boolean;
	}
	/** The cluster now runs a region this page can't show, which the draft's full region plans would drop. */
	| { kind: 'capacity-moved' }
	| { kind: 'lead-moved' }
	/** The schedule this draft edits is gone or was replaced: it can't be saved over. */
	| { kind: 'gone'; changes: string[]; unanswered: boolean }
	| { kind: 'unconfirmed' }
	| { kind: 'unknown'; message: string }
	| { kind: 'failed'; message: string };

interface SummaryItem {
	message: string;
	focus?: FieldPath<ScheduleFormValues>;
}

function summaryItems(
	errors: FieldErrors<ScheduleFormValues>,
	rows: readonly RegionRow[],
	order: readonly number[],
): SummaryItem[] {
	const items: SummaryItem[] = [];
	const add = (message: string | undefined, focus?: FieldPath<ScheduleFormValues>) => {
		if (message) { items.push({ message, focus }); }
	};
	add(errors.capacityNeededBy?.message, 'capacityNeededBy');
	add(errors.capacityOccurrence?.message, 'capacityOccurrence');
	add(errors.afterBusyPeriod?.message, 'afterBusyPeriod');
	add(errors.scaleDownAt?.message, 'scaleDownAt');
	add(errors.scaleDownOccurrence?.message, 'scaleDownOccurrence');
	for (const index of order) {
		const rowErrors = errors.targets?.[index];
		const name = rows[index].name;
		if (rowErrors?.quantity?.message) {
			add(`${name}: ${rowErrors.quantity.message}`, `targets.${index}.quantity`);
		}
		if (rowErrors?.regionId?.message) {
			add(`${name}: ${rowErrors.regionId.message}`, `targets.${index}.regionId`);
		}
	}
	const first = order[0];
	add(
		errors.targets?.root?.message,
		first === undefined
			? undefined
			: rows[first].kind === 'organization'
			? `targets.${first}.quantity`
			: `targets.${first}.regionId`,
	);
	add(errors.acknowledged?.message, 'acknowledged');
	return items;
}

/** One row of the review, ruled and inset as a table row is (`TABLE_CELL_INSET`); the label stacks above below `sm`. */
function ReviewRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="grid border-b border-grey-700 last:border-b-0 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
			<dt className="px-3 pt-2 text-muted-foreground sm:pb-2">{label}</dt>
			<dd className="px-3 pb-2 sm:pt-2">{children}</dd>
		</div>
	);
}

function ReviewBlock({ rows, order, values, limits, displayZone, rates, times }: {
	rows: readonly RegionRow[];
	order: readonly number[];
	values: ScheduleFormValues;
	limits: ScaleScheduleLimits;
	displayZone: string;
	rates: { current: number | undefined; planned: number | undefined } | null;
	times: { capacity: number | undefined; scaleDown: number | undefined | null };
}) {
	const capacity = times.capacity;
	const scaleDown = times.scaleDown ?? undefined;
	const time = (instant: number | undefined) => instant === undefined ? '—' : formatZonedDateTime(instant, displayZone);
	return (
		<dl className="grid text-sm">
			<ReviewRow label="Capacity needed by">{time(capacity)}</ReviewRow>
			<ReviewRow label="Scaling and billing scheduled to start">
				{time(capacity === undefined ? undefined : capacity - hoursToMs(limits.leadHours))}
			</ReviewRow>
			<ReviewRow label="Planned scale-down start">
				{values.afterBusyPeriod === 'keep' ? 'No scale-down scheduled' : time(scaleDown)}
			</ReviewRow>
			<ReviewRow label="Capacity by region (current → planned → return)">
				<ul className="grid gap-1">
					{order.map((index) => {
						const row = rows[index];
						const planned = targetInstances(row, values.targets[index]);
						const returned = values.afterBusyPeriod === 'keep' ? planned : row.currentInstances;
						return (
							<li key={row.key}>
								{row.name}: {row.currentInstances} → {planned ?? '—'} → {returned ?? '—'} instances
								{sameSizeTierLabel(row, values.targets[index]) && ` (${sameSizeTierLabel(row, values.targets[index])})`}
							</li>
						);
					})}
				</ul>
			</ReviewRow>
			{rates && (
				<ReviewRow label="Monthly capacity rates (current → planned)">
					{formatRate(rates.current)} → {formatRate(rates.planned)}
				</ReviewRow>
			)}
		</dl>
	);
}

/**
 * Opened from a read and never reset by a later one, so a poll can't undo a draft. Before sending it reads the
 * schedule and the cluster again: the limits are then current, and a schedule or capacity that moved is reviewed
 * rather than written over.
 */
export function ScheduleForm({
	mode,
	clusterId,
	opened,
	limits,
	rows: openedRows,
	lookup,
	planTypes,
	showRates,
	timeZone,
	displayZone,
	zoneLine,
	onSaved,
	onDiscard,
}: {
	mode: ScheduleFormMode;
	clusterId: string;
	opened: ScaleScheduleRead;
	limits: ScaleScheduleLimits;
	/** The cluster's regions when the draft opened. */
	rows: readonly RegionRow[];
	lookup: RegionLookup;
	planTypes: readonly SchemaPlan[] | undefined;
	showRates: boolean;
	timeZone: string;
	displayZone: string;
	zoneLine: ReactNode;
	onSaved: () => void;
	onDiscard: () => void;
}) {
	const queryClient = useQueryClient();
	const headingId = useId();
	const ackId = useId();
	const submitRefusalId = useId();
	const summaryRef = useRef<HTMLDivElement>(null);
	const { mutateAsync, isPending } = useScaleScheduleWrite();

	const [base, setBase] = useState(opened.schedule);
	// The capacity the person reviews, and the create's `baseline`: a cluster resized meanwhile is reviewed onto it.
	const [rows, setRows] = useState(openedRows);
	const sources = useMemo(() => ({ rows, lookup, timeZone }), [rows, lookup, timeZone]);
	const [initialDefaults] = useState(() => draftDefaults(mode, opened.schedule, sources));
	const baseDefaults = useRef(initialDefaults);
	// Changed rows first, fixed until a review re-bases them, so rows don't move under the pointer.
	const [order, setOrder] = useState(() => changedFirstOrder(rows, initialDefaults.targets));
	const oldReturns = useMemo(
		() =>
			mode === 'replan' && opened.schedule
				? new Map(rows.map((row) => {
					const saved = opened.schedule!.regions.find((region) => {
						const resolved = lookup.get(region.regionId);
						return resolved && regionCohortKey(resolved) === row.key;
					});
					return [row.key, saved?.after ?? row.currentInstances] as const;
				}))
				: null,
		[lookup, mode, opened.schedule, rows],
	);

	const saved: ScheduleTimes | null = mode === 'create' || !base
		? null
		: { capacityNeededBy: base.capacityNeededBy, scaleDownAt: base.scaleDownAt };
	const rules = useRef<Omit<DraftRules, 'now'>>({ timeZone, limits, rows, saved });
	useEffect(() => {
		rules.current = { ...rules.current, timeZone, limits, rows, saved };
	});
	const [resolver] = useState(() =>
		zodResolver(
			ScheduleFormSchema.superRefine((values, ctx) =>
				refineScheduleDraft(values, ctx, { ...rules.current, now: Date.now() })
			),
		)
	);
	const form = useForm<ScheduleFormValues>({
		mode: 'onTouched',
		resolver,
		defaultValues: initialDefaults,
		// A failed submit moves focus to the summary of what needs fixing instead.
		shouldFocusError: false,
	});

	const [refusal, setRefusal] = useState<DescribedRefusal | null>(null);
	const [outcome, setOutcome] = useState<Outcome | null>(null);
	const [showSummary, setShowSummary] = useState(false);
	const [focusRequest, setFocusRequest] = useState(0);
	const [busy, setBusy] = useState(false);
	const inFlight = useRef(false);
	// A send that outlives the page is a billable change nobody is looking at.
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const values = useWatch({ control: form.control }) as ScheduleFormValues;
	const [picked, setPicked] = useState<PickedTime | null>(null);
	const outgoing = outgoingTimes(values, {
		timeZone,
		saved,
		savedFields: saved ? baseDefaults.current : null,
		picked,
	});
	const capacityInstant = outgoing.capacity;

	// Timing or capacity changed: what was acknowledged no longer describes the draft.
	const draftKey = JSON.stringify([
		values.capacityNeededBy,
		values.capacityOccurrence,
		values.afterBusyPeriod,
		values.scaleDownAt,
		values.scaleDownOccurrence,
		values.targets,
		limits.leadHours,
	]);
	const acknowledgedFor = useRef(draftKey);
	useEffect(() => {
		if (acknowledgedFor.current === draftKey) { return; }
		acknowledgedFor.current = draftKey;
		if (form.getValues('acknowledged')) {
			form.setValue('acknowledged', false);
		}
		setRefusal(null);
	}, [draftKey, form]);

	useEffect(() => {
		if (focusRequest) { summaryRef.current?.focus(); }
	}, [focusRequest]);
	const failSubmit = () => {
		setShowSummary(true);
		setFocusRequest((request) => request + 1);
	};

	const reload = () => readScheduleNow(queryClient, clusterId);
	// Read privately: the check publishes nothing, so it must not mark the cluster as read for anything else.
	const readClusterRegions = async (): Promise<ClusterRegions> =>
		buildRegionRows((await fetchClusterRecord(clusterId)).plans ?? [], lookup, planTypes ?? []);
	const capacityMoved = (live: ClusterRegions) =>
		live.unresolvedRegionIds.length > 0 || !samePlans(currentRegionPlans(live.rows), currentRegionPlans(rows));

	/**
	 * Moves the draft onto what a newer read found: the schedule (`fresh`), the cluster's regions (`live`), or both,
	 * for the person to review before saving again. A draft that can't be saved over what was found ends here.
	 */
	const review = (
		{ fresh, live, unanswered }: { fresh?: ScaleScheduleRead; live?: ClusterRegions; unanswered: boolean },
	) => {
		if (live) {
			// The private read saw it; the page's cluster must too, or a new draft opens on the old capacity.
			void queryClient.invalidateQueries({ queryKey: getClusterInfoQueryOptions(clusterId).queryKey, exact: true });
		}
		if (live?.unresolvedRegionIds.length) {
			setOutcome({ kind: 'capacity-moved' });
			return;
		}
		const nextRows = live?.rows ?? rows;
		const nextBase = fresh ? fresh.schedule : base;
		const changes = [
			...(fresh ? describeScheduleChanges(base, fresh.schedule, displayZone) : []),
			...(live ? describeCapacityChanges(rows, nextRows) : []),
		];
		// Replaced, over, or planning a region this draft can't carry: it can't be saved over that.
		if (
			fresh && (mode === 'create' || !fresh.schedule || !sameSchedule(fresh.schedule, base)
					|| isScheduleOver(fresh.schedule.status))
			|| (mode !== 'create' && !!nextBase && unplacedPlans(nextRows, nextBase.regionPlans, lookup).length > 0)
		) {
			setOutcome({ kind: 'gone', changes, unanswered });
			return;
		}
		const nextDefaults = draftDefaults(mode, nextBase, { rows: nextRows, lookup, timeZone });
		const draft = form.getValues();
		const { values, reset } = rebaseDraft(draft, baseDefaults.current, nextDefaults, nextRows);
		// A choice the newer read replaced is named as replaced, not as kept.
		const conflicts = fresh
			? draftConflicts(draft, baseDefaults.current, nextDefaults, nextRows.filter((row) => !reset.includes(row)))
			: [];
		form.reset(values);
		baseDefaults.current = nextDefaults;
		if (fresh) { setBase(fresh.schedule); }
		if (live) {
			setRows(nextRows);
			setOrder(changedFirstOrder(nextRows, nextDefaults.targets));
		}
		setOutcome({
			kind: 'stale',
			about: fresh ? 'schedule' : 'capacity',
			changes,
			conflicts,
			reset: reset.map((row) => row.name),
			unanswered,
		});
	};

	const submit = async () => {
		if (inFlight.current) { return; }
		inFlight.current = true;
		setBusy(true);
		setRefusal(null);
		setOutcome(null);
		try {
			let fresh: ScaleScheduleRead;
			let live: ClusterRegions;
			try {
				// The cluster after the schedule, so a resize landing between them is still seen.
				fresh = await reload();
				if (!mounted.current) { return; }
				live = await readClusterRegions();
			} catch (error) {
				if (!mounted.current) { return; }
				setOutcome({
					kind: 'failed',
					message: `The schedule couldn't be checked before saving: ${describeError(error).message}`,
				});
				failSubmit();
				return;
			}
			if (!mounted.current) { return; }
			rules.current = { ...rules.current, limits: fresh.limits };
			const scheduleMoved = mode === 'create'
				? !!fresh.schedule && !isScheduleOver(fresh.schedule.status)
				: !stillAt(fresh, base);
			const moved = capacityMoved(live);
			if (scheduleMoved || moved) {
				review({ fresh: scheduleMoved ? fresh : undefined, live: moved ? live : undefined, unanswered: false });
				failSubmit();
				return;
			}
			// The billing start moved since it was shown: the acknowledgement was given for another one.
			if (fresh.limits.leadHours !== limits.leadHours) {
				form.setValue('acknowledged', false);
				setOutcome({ kind: 'lead-moved' });
				failSubmit();
				return;
			}
			if (!(await form.trigger()) || !mounted.current) {
				if (mounted.current) { failSubmit(); }
				return;
			}
			const body = buildScheduleWrite(form.getValues(), {
				timeZone,
				rows,
				saved,
				savedFields: saved ? baseDefaults.current : null,
				picked,
			});
			const against = mode === 'create' ? fresh.schedule : base;
			const baseline = currentRegionPlans(rows);
			const result = await settleScheduleWrite(
				() =>
					mutateAsync(
						mode === 'create'
							? { kind: 'create', clusterId, body: { ...body, baseline } }
							: { kind: 'change', clusterId, body: { revision: base!.revision, ...body } },
					),
				{
					reload,
					base: against,
					// A create is ours only as a new schedule: a finished one with the same values is the one it replaces.
					landed: (read) => writeLanded(mode, read.schedule, mode === 'create' ? { ...body, baseline } : body, against),
				},
			);
			if (!mounted.current) { return; }
			switch (result.kind) {
				case 'saved':
					onSaved();
					return;
				case 'refused': {
					// Nothing was saved: the cluster was resized after the review. Read it and review again.
					if (result.refusal.code === 'capacity-changed') {
						// Given for a capacity that is no longer the cluster's.
						form.setValue('acknowledged', false);
						let changed: ClusterRegions;
						try {
							changed = await readClusterRegions();
						} catch (error) {
							if (!mounted.current) { return; }
							setOutcome({
								kind: 'failed',
								message: `The cluster's capacity changed since you reviewed it, and it couldn't be read again: ${
									describeError(error).message
								}`,
							});
							break;
						}
						if (!mounted.current) { return; }
						if (capacityMoved(changed)) {
							review({ live: changed, unanswered: false });
							break;
						}
					}
					setRefusal(describeScheduleRefusal(result.refusal, { limits: fresh.limits, timeZone: displayZone }));
					break;
				}
				case 'stale':
					review({ fresh: result.read, unanswered: result.unanswered });
					break;
				case 'unconfirmed':
					setOutcome({ kind: 'unconfirmed' });
					break;
				case 'unknown':
				case 'failed':
					setOutcome(result);
					break;
			}
			failSubmit();
		} finally {
			inFlight.current = false;
			setBusy(false);
		}
	};

	const items = showSummary ? summaryItems(form.formState.errors, rows, order) : [];
	const submitRefusal = refusal?.control === 'submit' ? refusal : null;
	if (showSummary && refusal) {
		items.push({
			message: refusal.message,
			focus: refusal.control === 'capacityNeededBy'
				? 'capacityNeededBy'
				: refusal.control === 'scaleDownAt'
				? 'scaleDownAt'
				: undefined,
		});
	}
	if (
		showSummary && outcome && outcome.kind !== 'stale' && outcome.kind !== 'gone' && outcome.kind !== 'capacity-moved'
	) {
		items.push({
			message: outcome.kind === 'lead-moved'
				? LEAD_MOVED_TEXT
				: outcome.kind === 'unconfirmed'
				? "The control plane didn't confirm the save, and the schedule hasn't changed. Try again."
				: outcome.kind === 'unknown'
				? `${UNANSWERED_WRITE_MESSAGE} The schedule couldn't be read to check: ${outcome.message}`
				: outcome.message,
		});
	}

	const rates = showRates
		? {
			current: monthlyRate(currentRegionPlans(rows), planTypes, lookup),
			planned: monthlyRate(regionPlansFor(rows, values.targets), planTypes, lookup),
		}
		: null;
	const sending = busy || isPending;

	return (
		<Form {...form}>
			<form
				noValidate
				aria-labelledby={headingId}
				className="grid gap-8"
				onSubmit={form.handleSubmit(submit, failSubmit)}
			>
				<header className="grid gap-2">
					<h2 id={headingId} className="text-xl font-semibold">{TITLES[mode]}</h2>
					{mode === 'replan' && (
						<p className="text-sm text-muted-foreground">
							A re-plan starts from the cluster's capacity now. Check where each region returns to after the scale-down,
							then save.
						</p>
					)}
				</header>

				{(outcome?.kind === 'stale' || outcome?.kind === 'gone') && (
					<Alert variant="warning">
						<TriangleAlertIcon />
						<AlertTitle className="line-clamp-none">
							{outcome.unanswered
								? UNANSWERED_WRITE_MESSAGE
								: outcome.kind === 'gone'
								? 'This schedule changed, and this draft can no longer be saved.'
								: outcome.about === 'capacity'
								? "The cluster's capacity changed since you opened this draft. Review the changes, then save again."
								: 'This schedule changed since you opened it. Review the changes, then save again.'}
						</AlertTitle>
						<AlertDescription>
							<ul className="list-disc pl-5">
								{outcome.changes.map((change) => <li key={change}>{change}</li>)}
							</ul>
							{outcome.kind === 'stale' && outcome.conflicts.length > 0 && (
								<p>
									You both changed{' '}
									{outcome.conflicts.join(', ')}. Your version is kept: check it against the change above.
								</p>
							)}
							{outcome.kind === 'stale' && outcome.reset.length > 0 && (
								<p>
									What you chose for {outcome.reset.join(', ')}{' '}
									can't be kept with the capacity the cluster has now, so it was replaced. Check it before saving.
								</p>
							)}
							{outcome.kind === 'gone' && <p>Discard this draft to see the schedule as it is now.</p>}
						</AlertDescription>
					</Alert>
				)}

				{outcome?.kind === 'capacity-moved' && (
					<Alert variant="warning">
						<TriangleAlertIcon />
						<AlertTitle className="line-clamp-none">
							The cluster's capacity changed while this draft was open, and it now runs in a region this page can't
							show, so this draft can't be saved.
						</AlertTitle>
						<AlertDescription>
							<p>Discard this draft to see the cluster as it is now.</p>
						</AlertDescription>
					</Alert>
				)}

				{items.length > 0 && (
					<div
						ref={summaryRef}
						tabIndex={-1}
						role="alert"
						aria-labelledby={`${headingId}-summary`}
						className="rounded-lg border border-destructive p-4 text-sm focus-visible:outline-2 focus-visible:outline-ring"
					>
						<p id={`${headingId}-summary`} className="font-medium text-destructive">
							{pluralize(items.length, 'thing needs', 'things need')} fixing before this can be saved
						</p>
						<ul className="mt-2 grid list-disc gap-1 pl-5">
							{items.map((item) => (
								<li key={item.message}>
									{item.focus
										? (
											<button
												type="button"
												className="text-left underline"
												onClick={() => form.setFocus(item.focus!)}
											>
												{item.message}
											</button>
										)
										: item.message}
								</li>
							))}
						</ul>
					</div>
				)}

				{/* Held while sending: a change made then would be lost when the save lands. */}
				<fieldset disabled={sending} className="contents">
					<section aria-labelledby={`${headingId}-timing`} className="grid gap-5">
						<h3 id={`${headingId}-timing`} className="text-base font-semibold">Timing</h3>
						{zoneLine}
						<CapacityNeededByField
							timeZone={timeZone}
							refusal={refusal?.control === 'capacityNeededBy' ? refusal : null}
						/>
						<p className="text-sm">
							<strong className="font-medium">Scaling and billing scheduled to start</strong>{' '}
							{capacityInstant === undefined
								? `${pluralize(limits.leadHours, 'hour', 'hours')} before your target.`
								: `${formatZonedDateTime(capacityInstant - hoursToMs(limits.leadHours), displayZone)}, ${
									pluralize(limits.leadHours, 'hour', 'hours')
								} before your target.`}
						</p>
						<FormField
							control={form.control}
							name="afterBusyPeriod"
							render={({ field }) => (
								<FormItem>
									<p id={`${headingId}-after`} className="text-sm font-medium">After the busy period</p>
									<FormControl>
										<RadioGroup
											aria-labelledby={`${headingId}-after`}
											value={field.value}
											onValueChange={field.onChange}
											className="flex flex-wrap gap-x-6 gap-y-2"
										>
											{([['scale-down', 'Schedule a scale-down'], ['keep', 'Keep the added capacity']] as const).map((
												[value, label],
											) => (
												<div key={value} className="flex items-center gap-2 text-sm">
													<RadioGroupItem
														id={`${headingId}-after-${value}`}
														value={value}
														ref={value === 'scale-down' ? field.ref : undefined}
													/>
													<label htmlFor={`${headingId}-after-${value}`}>{label}</label>
												</div>
											))}
										</RadioGroup>
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>
						{values.afterBusyPeriod === 'scale-down' && (
							<ScaleDownFields
								capacityInstant={capacityInstant}
								limits={limits}
								timeZone={timeZone}
								displayZone={displayZone}
								refusal={refusal?.control === 'scaleDownAt' ? refusal : null}
								onPick={setPicked}
							/>
						)}
						{values.afterBusyPeriod === 'keep' && <p className="text-sm text-muted-foreground">{KEEP_CAPACITY_TEXT}</p>}
					</section>

					<section aria-labelledby={`${headingId}-regions`} className="grid gap-4">
						<h3 id={`${headingId}-regions`} className="text-base font-semibold">Regional changes</h3>
						<RegionTargets
							rows={rows}
							order={order}
							oldReturns={oldReturns}
							refusal={refusal?.control === 'regions' ? refusal : null}
						/>
					</section>
				</fieldset>

				<section aria-labelledby={`${headingId}-review`} className="grid gap-4">
					<h3 id={`${headingId}-review`} className="text-base font-semibold">Review and billing</h3>
					<ReviewBlock
						rows={rows}
						order={order}
						values={values}
						limits={limits}
						displayZone={displayZone}
						rates={rates}
						times={outgoing}
					/>
					<p className="max-w-3xl text-sm">{billingRule(showRates)}</p>
					<FormField
						control={form.control}
						name="acknowledged"
						render={({ field }) => (
							<FormItem>
								<div className="flex items-start gap-2 text-sm">
									<FormControl>
										<input
											id={ackId}
											type="checkbox"
											className="mt-0.5 size-4 cursor-pointer"
											checked={field.value}
											onChange={(event) => field.onChange(event.target.checked)}
											onBlur={field.onBlur}
											name={field.name}
											ref={field.ref}
											disabled={sending}
										/>
									</FormControl>
									<label htmlFor={ackId} className="cursor-pointer">{SCHEDULED_SCALING_BILLING.acknowledgement}</label>
								</div>
								<FormMessage />
							</FormItem>
						)}
					/>
					<RefusalText id={submitRefusalId} refusal={submitRefusal} />
					{outcome?.kind === 'lead-moved' && <p className="text-sm text-destructive">{LEAD_MOVED_TEXT}</p>}
					{outcome?.kind === 'unconfirmed' && (
						<p className="text-sm">
							The control plane didn't confirm the save, and the schedule hasn't changed. Try again.
						</p>
					)}
					{outcome?.kind === 'unknown' && (
						<p className="text-sm text-destructive">
							{UNANSWERED_WRITE_MESSAGE} The schedule couldn't be read to check: {outcome.message}
						</p>
					)}
					{outcome?.kind === 'failed' && <p className="text-sm text-destructive">{outcome.message}</p>}
					<div className="flex flex-wrap items-center gap-3">
						<Button
							type="submit"
							disabled={sending || outcome?.kind === 'gone' || outcome?.kind === 'capacity-moved'}
							aria-describedby={submitRefusal ? submitRefusalId : undefined}
						>
							{sending ? 'Saving…' : outcome?.kind === 'unconfirmed' ? 'Try again' : SUBMIT_LABELS[mode]}
						</Button>
						<Button type="button" variant="ghost" onClick={onDiscard} disabled={isPending}>
							Discard draft
						</Button>
					</div>
				</section>
			</form>
		</Form>
	);
}
