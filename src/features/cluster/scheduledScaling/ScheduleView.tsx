import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Form } from '@/components/ui/form/Form';
import { Table, TABLE_CELL_INSET, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useNow } from '@/hooks/useNow';
import {
	ScaleSchedule,
	ScaleScheduleActionName,
	ScaleScheduleLimits,
	ScaleScheduleRead,
} from '@/integrations/api/cluster/scaleSchedule';
import { UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { pluralize } from '@/lib/pluralize';
import { formatRelativeTime } from '@/lib/timeText';
import { formatZonedDateTime } from '@/lib/zonedTime';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClockIcon, TriangleAlertIcon } from 'lucide-react';
import { ReactNode, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { describeScheduleRefusal } from './describeScheduleRefusal';
import { readScheduleNow, ScheduleWrite, useScaleScheduleWrite } from './queries';
import { changedFirst } from './regionCapacity';
import {
	describeScheduleChanges,
	outgoingInstant,
	PickedTime,
	refineScaleDownDraft,
	sameInstant,
	sameSchedule,
	ScaleDownFormSchema,
	ScaleDownFormValues,
	wallTimeFields,
} from './scheduleDraft';
import {
	billingRule,
	CANCEL_DIALOG_TITLE,
	cancelEffectText,
	capacityLateText,
	isScaleUpPending,
	isScheduleOver,
	needsReplanText,
	phaseFailedText,
	removeScaleDownText,
	statusHeader,
} from './scheduleText';
import { settleScheduleWrite } from './scheduleWrites';
import { ScaleDownFields } from './TimingFields';

interface ActionState {
	sending: boolean;
	message: string | null;
	changes: string[];
}

const IDLE: ActionState = { sending: false, message: null, changes: [] };

/**
 * One of the view's own writes (cancel, add, move or remove the scale-down), settled the way the form's are: refused
 * with the reason, reviewed when the schedule moved, and confirmed after a lost answer only by what a fresh read holds.
 */
function useScheduleAction(clusterId: string, limits: ScaleScheduleLimits, displayZone: string) {
	const queryClient = useQueryClient();
	const { mutateAsync } = useScaleScheduleWrite();
	const [state, setState] = useState<ActionState>(IDLE);
	const inFlight = useRef(false);
	/** Done, or not; `latest` is the newer schedule a stale write was refused over, for the dialog to show next. */
	const run = async (
		write: ScheduleWrite,
		base: ScaleSchedule,
		landed: (read: ScaleScheduleRead) => boolean,
	): Promise<{ done: boolean; latest?: ScaleSchedule | null }> => {
		if (inFlight.current) { return { done: false }; }
		inFlight.current = true;
		setState({ ...IDLE, sending: true });
		let next: ActionState = IDLE;
		try {
			const result = await settleScheduleWrite(() => mutateAsync(write), {
				reload: () => readScheduleNow(queryClient, clusterId),
				base,
				landed,
			});
			switch (result.kind) {
				case 'saved':
					return { done: true };
				case 'refused':
					next = {
						...IDLE,
						message: describeScheduleRefusal(result.refusal, { limits, timeZone: displayZone }).message,
					};
					break;
				case 'stale':
					next = {
						...IDLE,
						message: result.unanswered
							? UNANSWERED_WRITE_MESSAGE
							: 'This schedule changed since you opened it. Check the changes, then try again.',
						changes: describeScheduleChanges(base, result.read.schedule, displayZone),
					};
					return { done: false, latest: result.read.schedule };
				case 'unconfirmed':
					next = {
						...IDLE,
						message: "The control plane didn't confirm this, and the schedule hasn't changed. Try again.",
					};
					break;
				case 'unknown':
					next = {
						...IDLE,
						message: `${UNANSWERED_WRITE_MESSAGE} The schedule couldn't be read to check: ${result.message}`,
					};
					break;
				case 'failed':
					next = { ...IDLE, message: result.message };
					break;
			}
			return { done: false };
		} finally {
			inFlight.current = false;
			setState(next);
		}
	};
	const replaced = () =>
		setState({
			...IDLE,
			message: 'This schedule was replaced while this was open, so this no longer applies to it. Close this to see it.',
		});
	const review = (before: ScaleSchedule, after: ScaleSchedule | null) =>
		setState({
			...IDLE,
			message: 'This schedule changed while this was open. Check the changes, then try again.',
			changes: describeScheduleChanges(before, after, displayZone),
		});
	return { ...state, run, review, replaced };
}

/**
 * A confirmation acts on the schedule it showed. When the read moves on while it is open, the first press shows what
 * changed and takes the newer revision as the one shown; only a press after that sends. A replaced schedule stops it.
 */
function useConfirmedSnapshot(schedule: ScaleSchedule, action: ReturnType<typeof useScheduleAction>) {
	const [shown, setShown] = useState(schedule);
	const [replaced, setReplaced] = useState(false);
	const stop = () => {
		setReplaced(true);
		action.replaced();
	};
	const send = async (
		write: (shown: ScaleSchedule) => ScheduleWrite,
		landed: (shown: ScaleSchedule) => (read: ScaleScheduleRead) => boolean,
	): Promise<boolean> => {
		if (!sameSchedule(schedule, shown)) {
			stop();
			return false;
		}
		if (schedule.revision !== shown.revision) {
			action.review(shown, schedule);
			setShown(schedule);
			return false;
		}
		const { done, latest } = await action.run(write(shown), shown, landed(shown));
		if (latest !== undefined && !sameSchedule(latest, shown)) {
			stop();
		} else if (latest) {
			setShown(latest);
		}
		return done;
	};
	return { send, replaced };
}

function ActionMessage({ message, changes }: { message: string | null; changes: string[] }) {
	if (!message) { return null; }
	return (
		<div role="alert" className="grid gap-1 text-sm text-destructive">
			<p>{message}</p>
			{changes.length > 0 && (
				<ul className="list-disc pl-5 text-foreground">
					{changes.map((change) => <li key={change}>{change}</li>)}
				</ul>
			)}
		</div>
	);
}

function CancelScheduleDialog({ onClose, clusterId, schedule, limits, displayZone }: {
	onClose: () => void;
	clusterId: string;
	schedule: ScaleSchedule;
	limits: ScaleScheduleLimits;
	displayZone: string;
}) {
	const action = useScheduleAction(clusterId, limits, displayZone);
	const { send, replaced } = useConfirmedSnapshot(schedule, action);
	const confirm = async () => {
		const done = await send(
			(shown) => ({ kind: 'cancel', clusterId, revision: shown.revision }),
			(shown) => (read) =>
				!read.schedule || (sameSchedule(read.schedule, shown) && read.schedule.status === 'cancelled'),
		);
		if (done) { onClose(); }
	};
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !action.sending) { onClose(); }
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{CANCEL_DIALOG_TITLE}</AlertDialogTitle>
					<AlertDialogDescription>{cancelEffectText(schedule)}</AlertDialogDescription>
				</AlertDialogHeader>
				<ActionMessage message={action.message} changes={action.changes} />
				<AlertDialogFooter>
					<AlertDialogCancel disabled={action.sending}>Keep schedule</AlertDialogCancel>
					<Button variant="destructive" disabled={action.sending || replaced} onClick={() => void confirm()}>
						{action.sending ? 'Cancelling…' : 'Cancel schedule'}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function RemoveScaleDownDialog({ onClose, clusterId, schedule, limits, displayZone }: {
	onClose: () => void;
	clusterId: string;
	schedule: ScaleSchedule;
	limits: ScaleScheduleLimits;
	displayZone: string;
}) {
	const action = useScheduleAction(clusterId, limits, displayZone);
	const { send, replaced } = useConfirmedSnapshot(schedule, action);
	const confirm = async () => {
		const done = await send(
			(shown) => ({ kind: 'change', clusterId, body: { revision: shown.revision, scaleDownAt: null } }),
			(shown) => (read) =>
				!!read.schedule && sameSchedule(read.schedule, shown) && read.schedule.revision !== shown.revision
				&& read.schedule.scaleDownAt === null,
		);
		if (done) { onClose(); }
	};
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !action.sending) { onClose(); }
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove the scale-down?</AlertDialogTitle>
					<AlertDialogDescription>{removeScaleDownText(schedule)}</AlertDialogDescription>
				</AlertDialogHeader>
				<ActionMessage message={action.message} changes={action.changes} />
				<AlertDialogFooter>
					<AlertDialogCancel disabled={action.sending}>Keep scale-down</AlertDialogCancel>
					<Button variant="destructive" disabled={action.sending || replaced} onClick={() => void confirm()}>
						{action.sending ? 'Removing…' : 'Remove scale-down'}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function ScaleDownDialog({ adding, onClose, clusterId, schedule, limits, timeZone, displayZone, zoneLine }: {
	adding: boolean;
	onClose: () => void;
	clusterId: string;
	schedule: ScaleSchedule;
	limits: ScaleScheduleLimits;
	timeZone: string;
	displayZone: string;
	zoneLine: ReactNode;
}) {
	const action = useScheduleAction(clusterId, limits, displayZone);
	const { send, replaced } = useConfirmedSnapshot(schedule, action);
	const [openedAt] = useState(schedule.scaleDownAt);
	const rules = useRef({ timeZone, limits, capacityNeededBy: schedule.capacityNeededBy, scaleDownAt: openedAt });
	rules.current = { timeZone, limits, capacityNeededBy: schedule.capacityNeededBy, scaleDownAt: openedAt };
	const [resolver] = useState(() =>
		zodResolver(ScaleDownFormSchema.superRefine((values, ctx) => refineScaleDownDraft(values, ctx, rules.current)))
	);
	// `openedAt` is the time the field opened on: sending "unchanged" must send what was shown, not a newer read's.
	const [picked, setPicked] = useState<PickedTime | null>(null);
	const [savedFields] = useState(() => {
		const fields = wallTimeFields(openedAt, timeZone);
		return { scaleDownAt: fields.wall, scaleDownOccurrence: fields.occurrence };
	});
	const form = useForm<ScaleDownFormValues>({ mode: 'onTouched', resolver, defaultValues: savedFields });
	const save = async (values: ScaleDownFormValues) => {
		const at = new Date(
			outgoingInstant(
				values.scaleDownAt,
				values.scaleDownOccurrence,
				timeZone,
				{ wall: savedFields.scaleDownAt, occurrence: savedFields.scaleDownOccurrence, instant: openedAt },
				picked,
			)!,
		).toISOString();
		const done = await send(
			(shown) => ({ kind: 'change', clusterId, body: { revision: shown.revision, scaleDownAt: at } }),
			(shown) => (read) =>
				!!read.schedule && sameSchedule(read.schedule, shown) && read.schedule.revision !== shown.revision
				&& sameInstant(read.schedule.scaleDownAt, at),
		);
		if (done) { onClose(); }
	};
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !action.sending) { onClose(); }
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{adding ? 'Schedule a scale-down' : 'Change scale-down'}</DialogTitle>
					<DialogDescription>
						Capacity needed by {formatZonedDateTime(schedule.capacityNeededBy, displayZone)}.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form noValidate className="grid gap-4" onSubmit={form.handleSubmit(save)}>
						{zoneLine}
						<fieldset disabled={action.sending} className="contents">
							<ScaleDownFields
								capacityInstant={Date.parse(schedule.capacityNeededBy)}
								limits={limits}
								timeZone={timeZone}
								displayZone={displayZone}
								refusal={null}
								onPick={setPicked}
							/>
						</fieldset>
						<ActionMessage message={action.message} changes={action.changes} />
						<DialogFooter>
							<Button type="button" variant="ghost" disabled={action.sending} onClick={onClose}>Close</Button>
							<Button type="submit" disabled={action.sending || replaced}>
								{action.sending ? 'Saving…' : 'Save scale-down'}
							</Button>
						</DialogFooter>
					</form>
				</Form>
			</DialogContent>
		</Dialog>
	);
}

function TimeValue({ value, happened, displayZone, now }: {
	value: string;
	/** A time something happened at, which no device clock running behind the control plane's puts in the future. */
	happened: boolean;
	displayZone: string;
	now: number;
}) {
	const instant = Date.parse(value);
	return (
		<span>
			<time dateTime={value}>{formatZonedDateTime(value, displayZone)}</time>{' '}
			<span className="text-muted-foreground">
				· {formatRelativeTime(value, happened && instant > now ? instant : now)}
			</span>
		</span>
	);
}

const ACTION_BUTTONS: Array<{ name: ScaleScheduleActionName; label: string }> = [
	{ name: 'edit', label: 'Edit schedule' },
	{ name: 'changeScaleDown', label: 'Change scale-down' },
	{ name: 'removeScaleDown', label: 'Remove scale-down' },
	{ name: 'scheduleScaleDown', label: 'Schedule a scale-down' },
	{ name: 'cancel', label: 'Cancel schedule' },
];

/**
 * A schedule as the control plane reports it. Its status, its problems and which buttons exist all come from the
 * read; the one thing derived here is the banner the spec asks for when the capacity time passes before the scale-up
 * is applied, limited to a scale-up that is waiting or running.
 */
export function ScheduleView({
	clusterId,
	organizationId,
	read,
	canUpdate,
	timeZone,
	displayZone,
	zoneLine,
	rates,
	canPlan,
	onEdit,
	onReplan,
	onCreate,
}: {
	clusterId: string;
	organizationId: string;
	read: ScaleScheduleRead & { schedule: ScaleSchedule };
	canUpdate: boolean;
	timeZone: string;
	displayZone: string;
	zoneLine: ReactNode;
	rates: { current: string; planned: string } | null;
	/** The cluster's regions are known well enough to open a draft. */
	canPlan: boolean;
	onEdit: () => void;
	onReplan: () => void;
	onCreate: () => void;
}) {
	const { schedule, limits } = read;
	const now = useNow();
	const [dialog, setDialog] = useState<'cancel' | 'remove' | 'add' | 'change' | null>(null);
	const over = isScheduleOver(schedule.status);
	const allowed = (name: ScaleScheduleActionName) => canUpdate && schedule.actions[name].allowed;
	const onAction: Record<ScaleScheduleActionName, () => void> = {
		edit: onEdit,
		cancel: () => setDialog('cancel'),
		changeScaleDown: () => setDialog('change'),
		removeScaleDown: () => setDialog('remove'),
		scheduleScaleDown: () => setDialog('add'),
	};
	const reasons = canUpdate
		? ACTION_BUTTONS.filter(({ name }) => !schedule.actions[name].allowed && schedule.actions[name].reason)
			.map(({ name }) => schedule.actions[name].reason!)
		: [];
	const capacityLate = (isScaleUpPending(schedule.status) || schedule.status === 'scaling-up')
		&& !schedule.scaleUpAppliedAt && Date.parse(schedule.capacityNeededBy) <= now;
	const attention = schedule.attention;
	const pending = over ? '—' : 'Not yet';
	const timeline: Array<{ label: string; value: string | null; happened: boolean; missing: string }> = [
		{ label: 'Capacity needed by', value: schedule.capacityNeededBy, happened: false, missing: '—' },
		{ label: 'Planned scale-up start', value: schedule.scaleUpStartsAt, happened: false, missing: '—' },
		{ label: 'Scale-up applied', value: schedule.scaleUpAppliedAt, happened: true, missing: pending },
		{
			label: 'Planned scale-down start',
			value: schedule.scaleDownAt,
			happened: false,
			missing: 'No scale-down scheduled',
		},
		{
			label: 'Scale-down applied',
			value: schedule.scaleDownAppliedAt,
			happened: true,
			missing: schedule.scaleDownAt ? pending : '—',
		},
	];
	const regions = changedFirst(
		schedule.regions.map((region) => ({ ...region, changed: region.target !== region.before })),
	);

	return (
		<div className="grid gap-6">
			<header className="grid gap-1">
				<div className="flex items-center gap-3">
					<CalendarClockIcon className="size-5 text-primary" aria-hidden="true" />
					<h2 className="text-xl font-semibold">{statusHeader(schedule.status)}</h2>
				</div>
				{schedule.cancelledAt && (
					<p className="text-sm text-muted-foreground">
						Cancelled {formatZonedDateTime(schedule.cancelledAt, displayZone)}
					</p>
				)}
			</header>

			{attention?.kind === 'needs-replan' && (
				<Alert variant="warning">
					<TriangleAlertIcon />
					<AlertTitle className="line-clamp-none">
						{needsReplanText(formatZonedDateTime(schedule.scaleUpStartsAt, displayZone))}
					</AlertTitle>
					{allowed('edit') && (
						<AlertDescription>
							<Button size="sm" className="mt-2" disabled={!canPlan} onClick={onReplan}>Re-plan scale-up</Button>
						</AlertDescription>
					)}
				</Alert>
			)}
			{attention?.kind === 'failed' && (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertTitle className="line-clamp-none">{phaseFailedText(attention.phase)}</AlertTitle>
					<AlertDescription>
						{attention.message && <p>{attention.message}</p>}
						<Link to={`/${organizationId}/${clusterId}/instances`} className="underline">View instances</Link>
					</AlertDescription>
				</Alert>
			)}
			{capacityLate && (
				<Alert variant="warning">
					<TriangleAlertIcon />
					<AlertTitle className="line-clamp-none">
						{capacityLateText(formatZonedDateTime(schedule.capacityNeededBy, displayZone), schedule.status)}
					</AlertTitle>
				</Alert>
			)}

			{zoneLine}
			<dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
				{timeline.map(({ label, value, happened, missing }) => (
					<div key={label} className="contents">
						<dt className="text-muted-foreground">{label}</dt>
						<dd>
							{value
								? <TimeValue value={value} happened={happened} displayZone={displayZone} now={now} />
								: <span className="text-muted-foreground">{missing}</span>}
						</dd>
					</div>
				))}
			</dl>

			{canUpdate && (
				<div className="grid gap-2">
					<div className="flex flex-wrap gap-2">
						{ACTION_BUTTONS.filter(({ name }) => allowed(name)).map(({ name, label }) => (
							<Button
								key={name}
								variant={name === 'cancel' || name === 'removeScaleDown' ? 'destructiveOutline' : 'outline'}
								size="sm"
								disabled={name === 'edit' && !canPlan}
								onClick={onAction[name]}
							>
								{label}
							</Button>
						))}
						{over && <Button size="sm" disabled={!canPlan} onClick={onCreate}>Schedule a scale-up</Button>}
					</div>
					{reasons.length > 0 && (
						<ul className="grid gap-1 text-sm text-muted-foreground">
							{reasons.map((reason) => <li key={reason}>{reason}</li>)}
						</ul>
					)}
				</div>
			)}

			<section aria-labelledby="scheduled-capacity" className="grid gap-2">
				<h3 id="scheduled-capacity" className="text-base font-semibold">Capacity</h3>
				<div className="overflow-x-auto">
					<Table className={TABLE_CELL_INSET}>
						<TableHeader>
							<TableRow>
								<TableHead>Region</TableHead>
								<TableHead>Before scale-up</TableHead>
								<TableHead>Capacity after scale-up</TableHead>
								<TableHead>Capacity after scale-down</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{regions.map((region) => (
								<TableRow key={region.regionId}>
									<TableCell className="font-medium">{region.region}</TableCell>
									<TableCell>{pluralize(region.before, 'instance', 'instances')}</TableCell>
									<TableCell>{pluralize(region.target, 'instance', 'instances')}</TableCell>
									<TableCell>
										{schedule.scaleDownAt ? pluralize(region.after, 'instance', 'instances') : 'No scale-down'}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			</section>

			<section aria-labelledby="scheduled-billing" className="grid gap-2 text-sm">
				<h3 id="scheduled-billing" className="text-base font-semibold">Billing</h3>
				{rates && <p>Monthly capacity rates: {rates.current} → {rates.planned}</p>}
				<p className="max-w-3xl">{billingRule(!!rates)}</p>
			</section>

			{dialog === 'cancel' && (
				<CancelScheduleDialog
					onClose={() => setDialog(null)}
					clusterId={clusterId}
					schedule={schedule}
					limits={limits}
					displayZone={displayZone}
				/>
			)}
			{dialog === 'remove' && (
				<RemoveScaleDownDialog
					onClose={() => setDialog(null)}
					clusterId={clusterId}
					schedule={schedule}
					limits={limits}
					displayZone={displayZone}
				/>
			)}
			{(dialog === 'add' || dialog === 'change') && (
				<ScaleDownDialog
					adding={dialog === 'add'}
					onClose={() => setDialog(null)}
					clusterId={clusterId}
					schedule={schedule}
					limits={limits}
					timeZone={timeZone}
					displayZone={displayZone}
					zoneLine={zoneLine}
				/>
			)}
		</div>
	);
}
