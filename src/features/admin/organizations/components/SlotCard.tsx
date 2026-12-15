import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { SlotDraft, SlotFields } from '@/features/admin/organizations/components/SlotFields';
import {
	UpgradeSlot,
	upgradeSlotQueryOptions,
	useChangeUpgradeSlotMutation,
	weeksOfTrack,
} from '@/features/admin/organizations/organizationsAdminApi';
import { StaffRef } from '@/features/admin/upgrades/components/EntityRefs';
import {
	orDash,
	RefreshFailedNotice,
	refusedOutright,
	ReportSection,
} from '@/features/admin/upgrades/components/ReportSection';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { describeSlot, formatMonth, formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';

export function SlotCard({ organizationId, organizationName, track, canManage, hours, staffedWindow }: {
	organizationId: string;
	organizationName: string | null;
	/** `undefined` until the organization is read: no edit before its track's weeks are known. */
	track: string | undefined;
	canManage: boolean;
	hours: (current?: number) => number[];
	staffedWindow: string | null;
}) {
	const query = useQuery(upgradeSlotQueryOptions(organizationId));
	const { data: slot, isLoading, isError, error } = query;
	const [editing, setEditing] = useState(false);
	const refused = isError && refusedOutright(error);
	// A refused account's dialog is closed for good, not hidden until the refusal clears.
	useEffect(() => {
		if (refused || !canManage) { setEditing(false); }
	}, [refused, canManage]);

	return (
		<Card>
			<CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-1.5">
					<CardTitle>Upgrade slot</CardTitle>
					<CardDescription>
						The organization's stage clusters upgrade in this slot each month, and its production clusters after them.
					</CardDescription>
				</div>
				{canManage && track !== undefined && slot !== undefined && !refused && (
					<Button
						variant="outline"
						className="shrink-0 self-start"
						onClick={() => setEditing(true)}
					>
						{slot ? 'Change slot' : 'Set slot'}
					</Button>
				)}
			</CardHeader>
			<CardContent className="space-y-4">
				{isLoading
					? <Skeleton className="h-16 w-full" />
					: isError && (!slot || refusedOutright(error))
					? <AdminLoadError what="the upgrade slot" error={error} permissions={['upgrade:read']} query={query} />
					: slot === null
					? (
						<p className="text-sm text-muted-foreground">
							No slot yet. Automatic assignment gives one to an organization with a paid cluster while automatic
							upgrades are on.
						</p>
					)
					: slot && (
						<>
							{isError && <RefreshFailedNotice what="the slot" query={query} />}
							<SlotDetails
								organizationId={organizationId}
								organizationName={organizationName}
								track={track}
								slot={slot}
								canManage={canManage}
								staffedWindow={staffedWindow}
							/>
						</>
					)}
			</CardContent>
			{editing && canManage && !refused && track !== undefined && slot !== undefined && (
				<SlotDialog
					organizationId={organizationId}
					track={track}
					slot={slot}
					hours={hours}
					onClose={() => setEditing(false)}
				/>
			)}
		</Card>
	);
}

const TRACK_NAMES: Record<string, string> = { standard: 'Standard', conservative: 'Conservative' };

/** The track a slot's weeks come from; the slot itself does not carry it, the organization does. */
function describeTrack(track: string) {
	const weeks = weeksOfTrack(track);
	const name = Object.hasOwn(TRACK_NAMES, track) ? TRACK_NAMES[track] : `${track}, read as standard`;
	return `${name}: ${weeks.length === 1 ? `week ${weeks[0]} only` : `weeks ${weeks[0]} to ${weeks.at(-1)}`}`;
}

function SlotDetails({ organizationId, organizationName, track, slot, canManage, staffedWindow }: {
	organizationId: string;
	organizationName: string | null;
	track: string | undefined;
	slot: UpgradeSlot;
	canManage: boolean;
	staffedWindow: string | null;
}) {
	const offHoursId = useId();
	const [confirming, setConfirming] = useState<boolean | null>(null);
	const offHours = useChangeUpgradeSlotMutation();
	useEffect(() => {
		if (!canManage) { setConfirming(null); }
	}, [canManage]);
	const name = organizationName ?? organizationId;
	return (
		<>
			<dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
				<div>
					<dt className="text-muted-foreground">Track</dt>
					<dd>{track === undefined ? '—' : describeTrack(track)}</dd>
				</div>
				<div>
					<dt className="text-muted-foreground">Stage upgrade time</dt>
					<dd>{describeSlot(slot)}</dd>
				</div>
				<div>
					<dt className="text-muted-foreground">Assigned</dt>
					<dd>
						{slot.assignedBy ? <StaffRef userId={slot.assignedBy} /> : '—'}, {formatUtc(slot.assignedAt)}
					</dd>
				</div>
				{slot.hold?.on && (
					<div>
						<dt className="text-muted-foreground">Conservative hold</dt>
						<dd>
							On, set by {slot.hold.by ? <StaffRef userId={slot.hold.by} /> : '—'}, {formatUtc(slot.hold.at)}
						</dd>
					</div>
				)}
			</dl>
			<div className="space-y-1">
				<div className="flex items-center gap-3">
					<Switch
						id={offHoursId}
						checked={slot.offHours === true}
						disabled={!canManage || offHours.isPending}
						aria-describedby={`${offHoursId}-window`}
						onCheckedChange={setConfirming}
					/>
					<Label htmlFor={offHoursId}>Off-hours: may upgrade outside the staffed window</Label>
				</div>
				<p id={`${offHoursId}-window`} className="text-xs text-muted-foreground">
					{staffedWindow ? `The staffed window is ${staffedWindow}.` : 'The staffed window is not known.'}
				</p>
				{offHours.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(offHours.error).message}</p>
				)}
			</div>
			{confirming !== null && (
				<AlertDialog
					open
					onOpenChange={(open) => !open && !offHours.isPending && setConfirming(null)}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>
								{confirming ? `Let ${name} upgrade outside staffed hours?` : `Keep ${name} to staffed hours?`}
							</AlertDialogTitle>
							<AlertDialogDescription>
								{confirming
									? `Its upgrade steps may then run at any hour, not only ${staffedWindow ?? 'in the staffed window'}.`
									: `Its upgrade steps then run only ${staffedWindow ?? 'in the staffed window'}.`}{' '}
								A cycle whose notice already went out keeps its dates.
							</AlertDialogDescription>
						</AlertDialogHeader>
						{offHours.isError && (
							<p role="alert" className="text-sm text-destructive">{describeError(offHours.error).message}</p>
						)}
						<AlertDialogFooter>
							<AlertDialogCancel disabled={offHours.isPending}>Cancel</AlertDialogCancel>
							<AlertDialogAction
								disabled={!canManage || offHours.isPending}
								onClick={(event) => {
									event.preventDefault();
									offHours.mutate(withSession({ organizationId, offHours: confirming }), {
										onSuccess: () => setConfirming(null),
									});
								}}
							>
								{offHours.isPending ? 'Saving…' : confirming ? 'Allow off-hours' : 'Staffed hours only'}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
			<ReportSection
				title="Next cycles"
				window="the next three months"
				description="As planned now: a month whose notice already went out keeps its dates when the slot moves."
				rows={[...slot.upcoming].sort((a, b) => a.month.localeCompare(b.month))}
				rowKey={(cycle) => cycle.month}
				empty="No cycle is planned in the next three months."
				columns={[
					{ header: 'Month', cell: (cycle) => formatMonth(cycle.month) },
					{ header: 'Notice', cell: (cycle) => formatUtc(cycle.noticeAt) },
					{ header: 'Stage', cell: (cycle) => formatUtc(cycle.stageAt) },
					{ header: 'Production', cell: (cycle) => formatUtc(cycle.productionAt) },
					{ header: 'Skipped', wrap: 'words', cell: (cycle) => orDash(cycle.skipReason) },
				]}
			/>
		</>
	);
}

function SlotDialog({ organizationId, track: openedTrack, slot: current, hours, onClose }: {
	organizationId: string;
	track: string;
	slot: UpgradeSlot | null;
	hours: (current?: number) => number[];
	onClose: () => void;
}) {
	// The slot as the dialog opened on: a refresh while it is open must not turn another operator's move into one
	// this save reverts.
	const [slot] = useState(current);
	const [track] = useState(openedTrack);
	const trackWeeks = weeksOfTrack(track);
	const weeks = slot && !trackWeeks.includes(slot.week) ? [...trackWeeks, slot.week].sort() : trackWeeks;
	const [draft, setDraft] = useState<SlotDraft>(() => ({
		week: slot?.week ?? weeks[0],
		weekday: slot?.weekday ?? 1,
		startHourUtc: slot?.startHourUtc ?? hours()[0] ?? 15,
	}));
	const mutation = useChangeUpgradeSlotMutation();
	const change = slot
		? Object.fromEntries(
			(['week', 'weekday', 'startHourUtc'] as const)
				.filter((field) => draft[field] !== slot[field])
				.map((field) => [field, draft[field]]),
		)
		: draft;
	const unchanged = Object.keys(change).length === 0;

	const save = () => {
		if (unchanged) { return; }
		mutation.mutate(withSession({ organizationId, openedWith: slot, ...change }), { onSuccess: onClose });
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{slot ? 'Change the upgrade slot' : 'Set an upgrade slot'}</DialogTitle>
					<DialogDescription>
						Automatic assignment never moves a slot once set. A cycle whose notice already went out this month keeps its
						dates; the new slot applies from the next one.
					</DialogDescription>
				</DialogHeader>
				<SlotFields draft={draft} onChange={setDraft} hours={hours(slot?.startHourUtc)} weeks={weeks} />
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending || unchanged}>
						{mutation.isPending ? 'Saving…' : unchanged ? 'No changes to save' : 'Save slot'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
