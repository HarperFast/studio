import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { SlotDraft, SlotFields } from '@/features/admin/organizations/components/SlotFields';
import {
	UPGRADE_TRACKS,
	UpgradeSlot,
	useChangeUnslottedTrackMutation,
	useChangeUpgradeSlotMutation,
	weeksOfTrack,
} from '@/features/admin/organizations/organizationsAdminApi';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { describeError } from '@/react-query/queryClient';
import { useEffect, useId, useState } from 'react';

const weekList = (weeks: readonly number[]) =>
	weeks.length === 1 ? `week ${weeks[0]}` : `week ${weeks.slice(0, -1).join(', ')} or ${weeks.at(-1)}`;

function describeTrack(track: string) {
	const weeks = `Its stage upgrades in ${weekList(weeksOfTrack(track))} of the month`;
	return track === 'conservative' ? `${weeks}, and may hold one minor behind.` : `${weeks}.`;
}

export function TrackCard({ organizationId, track, slot, canManage, hours }: {
	organizationId: string;
	track: string;
	/** `undefined` while the slot is still being read. */
	slot: UpgradeSlot | null | undefined;
	canManage: boolean;
	hours: (current?: number) => number[];
}) {
	const [moving, setMoving] = useState(false);
	// A refused account's dialog is closed for good, not hidden until the refusal clears.
	useEffect(() => {
		if (!canManage) { setMoving(false); }
	}, [canManage]);
	const target = UPGRADE_TRACKS.find((candidate) => candidate !== track) ?? 'standard';
	return (
		<Card>
			<CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-1.5">
					<CardTitle className="flex items-center gap-2">
						Upgrade track <Badge variant="outline">{track}</Badge>
					</CardTitle>
					<CardDescription>
						{track === 'standard' || track === 'conservative'
							? describeTrack(track)
							: `Central manager treats this track as standard. ${describeTrack('standard')}`}
					</CardDescription>
				</div>
				{canManage && slot !== undefined && (
					<Button
						variant="outline"
						className="shrink-0 self-start"
						onClick={() => setMoving(true)}
					>
						Move to {target}
					</Button>
				)}
			</CardHeader>
			{moving && canManage && slot !== undefined && (
				<TrackDialog
					organizationId={organizationId}
					target={target}
					slot={slot}
					hours={hours}
					onClose={() => setMoving(false)}
				/>
			)}
		</Card>
	);
}

function TrackDialog({ organizationId, target: asked, slot: current, hours, onClose }: {
	organizationId: string;
	target: string;
	slot: UpgradeSlot | null;
	hours: (current?: number) => number[];
	onClose: () => void;
}) {
	// Whether it had a slot when the dialog opened decides the write; a slot assigned meanwhile is that write's 409.
	const [slot] = useState(current);
	// So is the destination: a refresh showing another operator's move must not turn this one around.
	const [target] = useState(asked);
	const id = useId();
	const [choice, setChoice] = useState<'automatic' | 'named'>('automatic');
	const weeks = weeksOfTrack(target);
	const [draft, setDraft] = useState<SlotDraft>(() => ({
		week: slot && weeks.includes(slot.week) ? slot.week : weeks[0],
		weekday: slot?.weekday ?? 1,
		startHourUtc: slot?.startHourUtc ?? hours()[0] ?? 15,
	}));
	const move = useChangeUpgradeSlotMutation();
	const unslotted = useChangeUnslottedTrackMutation();
	const mutation = slot ? move : unslotted;

	const save = () => {
		if (slot) {
			const named = choice === 'named' ? { ...draft, openedWith: slot } : {};
			move.mutate(withSession({ organizationId, track: target, ...named }), {
				onSuccess: onClose,
			});
		} else {
			unslotted.mutate(withSession({ organizationId, upgradeTrack: target }), { onSuccess: onClose });
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Move to the {target} track</DialogTitle>
					<DialogDescription>
						{slot
							? 'The slot moves with the track. A cycle whose notice already went out keeps its dates; the move applies from the next one.'
							: 'The organization has no slot yet, so only its track changes. Automatic assignment then slots it in the new track’s weeks.'}
					</DialogDescription>
				</DialogHeader>
				{slot && (
					<div className="space-y-3">
						<p className="text-sm text-muted-foreground">{describeTrack(target)}</p>
						<RadioGroup
							aria-label="The slot on the new track"
							value={choice}
							onValueChange={(value) => setChoice(value as 'automatic' | 'named')}
						>
							<div className="flex items-center gap-2">
								<RadioGroupItem id={`${id}-automatic`} value="automatic" />
								<Label htmlFor={`${id}-automatic`}>Let central manager choose the least-loaded slot</Label>
							</div>
							<div className="flex items-center gap-2">
								<RadioGroupItem id={`${id}-named`} value="named" />
								<Label htmlFor={`${id}-named`}>Name the slot</Label>
							</div>
						</RadioGroup>
						{choice === 'named' && (
							<SlotFields draft={draft} onChange={setDraft} hours={hours(slot.startHourUtc)} weeks={weeks} />
						)}
					</div>
				)}
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending}>
						{mutation.isPending ? 'Moving…' : `Move to ${target}`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
