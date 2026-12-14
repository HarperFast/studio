import { columnClass, PaddedTable, WrappedText } from '@/components/PaddedTable';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/buttonVariants';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	BlackoutFields,
	blackoutsQueryOptions,
	UpgradeBlackout,
	useAddBlackoutMutation,
	useChangeBlackoutMutation,
} from '@/features/admin/upgrades/blackouts/blackoutsApi';
import { StaffRef } from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, usePaged } from '@/features/admin/upgrades/components/Pager';
import {
	ACTIONS_HEADER,
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { ViewFilter } from '@/features/admin/upgrades/components/ViewFilter';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc, fromUtcInput, toUtcInput } from '@/features/admin/upgrades/upgradeFormat';
import { useNow } from '@/features/admin/upgrades/useNow';
import { useStaffPermission } from '@/hooks/useAuth';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

type Editing = { kind: 'add' } | { kind: 'change' | 'end'; blackout: UpgradeBlackout } | null;

type BlackoutView = 'current' | 'history' | 'all';

function statusOf(blackout: UpgradeBlackout, now: number) {
	if (blackout.endedAt) { return { label: 'Ended early', variant: 'outline' as const, past: true }; }
	if (Date.parse(blackout.endsAt) <= now) { return { label: 'Over', variant: 'outline' as const, past: true }; }
	if (Date.parse(blackout.startsAt) <= now) { return { label: 'In force', variant: 'warning' as const, past: false }; }
	return { label: 'Upcoming', variant: 'secondary' as const, past: false };
}

const describeWindow = (blackout: UpgradeBlackout) =>
	`${formatUtc(blackout.startsAt)} to ${formatUtc(blackout.endsAt)}`;

export function BlackoutsAdminPage() {
	const query = useQuery(blackoutsQueryOptions());
	const { data: blackouts, isLoading, isError, error } = query;
	const now = useNow();
	const canManage = useStaffPermission('upgradePolicy:manage');
	const [editing, setEditing] = useState<Editing>(null);
	const [view, setView] = useState<BlackoutView>('current');
	const headingId = useId();
	const refused = isError && refusedOutright(error);
	const editable = canManage && !refused && blackouts != null;
	useEffect(() => {
		if (!editable) { setEditing(null); }
	}, [editable]);
	const close = () => setEditing(null);
	const past = (blackouts ?? []).filter((blackout) => statusOf(blackout, now).past);
	const shown = (blackouts ?? [])
		.filter((blackout) => view === 'all' || (view === 'history') === statusOf(blackout, now).past)
		// History reads most recent first; what is ahead, soonest first.
		.sort((a, b) => view === 'history' ? b.startsAt.localeCompare(a.startsAt) : a.startsAt.localeCompare(b.startsAt));
	const paged = usePaged(shown, LIST_PAGE_SIZE, view);

	return (
		<div className="max-w-6xl space-y-6">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h1 id={headingId} className="text-2xl font-light">Blackouts</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						Date ranges in which no automatic upgrade runs. A cycle date inside one moves to the first staffed day after
						it in the same month, or the month's cycle is skipped.
					</p>
				</div>
				{editable && (
					<Button
						variant="submit"
						className="shrink-0 self-start"
						onClick={() => setEditing({ kind: 'add' })}
					>
						<PlusIcon />
						New blackout
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!blackouts || refused)
				? <AdminLoadError what="the blackouts" error={error} permissions={['upgrade:read']} query={query} />
				: blackouts === null
				? <NotServedNotice what="blackouts" />
				: blackouts && (
					<>
						{isError && <RefreshFailedNotice what="the blackouts" query={query} />}
						<ViewFilter<BlackoutView>
							label="Blackouts to show"
							value={view}
							onChange={setView}
							options={[
								['current', `In force and upcoming (${blackouts.length - past.length})`],
								['history', `Over or ended (${past.length})`],
								['all', `All (${blackouts.length})`],
							]}
						/>
						{shown.length === 0
							? (
								<p className="text-sm text-muted-foreground">
									{blackouts.length === 0
										? 'No blackout is entered.'
										: view === 'current'
										? 'No blackout is in force or upcoming.'
										: 'No blackout is over or ended yet.'}
								</p>
							)
							: (
								<>
									<PaddedTable aria-labelledby={headingId}>
										<TableHeader>
											<TableRow>
												<TableHead>Starts</TableHead>
												<TableHead>Ends</TableHead>
												<TableHead>Reason</TableHead>
												<TableHead>Entered by</TableHead>
												<TableHead>Status</TableHead>
												{editable && (
													<TableHead>
														<span className="sr-only">{ACTIONS_HEADER}</span>
													</TableHead>
												)}
											</TableRow>
										</TableHeader>
										<TableBody>
											{paged.visible.map((blackout) => {
												const status = statusOf(blackout, now);
												return (
													<TableRow key={blackout.id} aria-label={blackout.reason || blackout.id}>
														<TableCell className={columnClass({})}>{formatUtc(blackout.startsAt)}</TableCell>
														<TableCell className={columnClass({})}>{formatUtc(blackout.endsAt)}</TableCell>
														<TableCell className={columnClass({ wrap: 'words' })}>
															<WrappedText>{blackout.reason}</WrappedText>
														</TableCell>
														<TableCell className={columnClass({})}>
															{blackout.createdBy ? <StaffRef userId={blackout.createdBy} /> : '—'}
														</TableCell>
														<TableCell className={columnClass({})}>
															<Badge variant={status.variant}>{status.label}</Badge>
															{blackout.endedAt && (
																<span className="block text-xs text-muted-foreground">
																	{formatUtc(blackout.endedAt)}
																	{blackout.endedBy && (
																		<>
																			{' by '}
																			<StaffRef userId={blackout.endedBy} />
																		</>
																	)}
																</span>
															)}
														</TableCell>
														{editable && (
															<TableCell className={columnClass({ align: 'end' })}>
																{!status.past && (
																	<div className="flex justify-end gap-1">
																		<Button
																			variant="ghost"
																			size="sm"
																			aria-label={`Change the blackout ${describeWindow(blackout)}`}
																			onClick={() => setEditing({ kind: 'change', blackout })}
																		>
																			Change
																		</Button>
																		<Button
																			variant="destructiveGhost"
																			size="sm"
																			aria-label={`End the blackout ${describeWindow(blackout)}`}
																			onClick={() => setEditing({ kind: 'end', blackout })}
																		>
																			End
																		</Button>
																	</div>
																)}
															</TableCell>
														)}
													</TableRow>
												);
											})}
										</TableBody>
									</PaddedTable>
									<Pager label="Blackouts" paged={paged} />
								</>
							)}
					</>
				)}
			{editable && editing?.kind === 'add' && <BlackoutDialog onClose={close} />}
			{editable && editing?.kind === 'change' && <BlackoutDialog blackout={editing.blackout} onClose={close} />}
			{editable && editing?.kind === 'end' && <EndBlackoutDialog blackout={editing.blackout} onClose={close} />}
		</div>
	);
}

function BlackoutDialog({ blackout: opened, onClose }: { blackout?: UpgradeBlackout; onClose: () => void }) {
	const id = useId();
	const [blackout] = useState(opened);
	const add = useAddBlackoutMutation();
	const change = useChangeBlackoutMutation();
	const mutation = blackout ? change : add;
	const startRef = useRef<HTMLInputElement>(null);
	const endRef = useRef<HTMLInputElement>(null);
	const [startsAt, setStartsAt] = useState(toUtcInput(blackout?.startsAt));
	const [endsAt, setEndsAt] = useState(toUtcInput(blackout?.endsAt));
	const [reason, setReason] = useState(blackout?.reason ?? '');
	const [badTime, setBadTime] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const unchanged = !!blackout && !badTime && startsAt === toUtcInput(blackout.startsAt)
		&& endsAt === toUtcInput(blackout.endsAt) && reason.trim() === blackout.reason;

	const save = () => {
		// A time left as it was keeps its stored value, which the minute-wide input may have rounded or failed to show.
		const read = (value: string, stored: string | undefined, badInput?: boolean) =>
			stored !== undefined && value === toUtcInput(stored) && !badInput
				? { ok: true as const, iso: stored }
				: fromUtcInput(value, badInput);
		const start = read(startsAt, blackout?.startsAt, startRef.current?.validity.badInput);
		const end = read(endsAt, blackout?.endsAt, endRef.current?.validity.badInput);
		if (!start.ok || !start.iso || !end.ok || !end.iso) { return setFormError('Give a complete start and end.'); }
		if (Date.parse(end.iso) <= Date.parse(start.iso)) { return setFormError('The end must be after the start.'); }
		if (!reason.trim()) { return setFormError('Say why: staff and the plan report read it.'); }
		setFormError(null);
		if (!blackout) {
			return add.mutate(withSession({ blackout: { startsAt: start.iso, endsAt: end.iso, reason: reason.trim() } }), {
				onSuccess: onClose,
			});
		}
		const fields: BlackoutFields = {
			...(startsAt === toUtcInput(blackout.startsAt) ? {} : { startsAt: start.iso }),
			...(endsAt === toUtcInput(blackout.endsAt) ? {} : { endsAt: end.iso }),
			...(reason.trim() === blackout.reason ? {} : { reason: reason.trim() }),
		};
		if (Object.keys(fields).length === 0) { return; }
		change.mutate(withSession({ opened: blackout, fields }), { onSuccess: onClose });
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{blackout ? 'Change the blackout' : 'New blackout'}</DialogTitle>
					<DialogDescription>
						Times are UTC. A blackout can be entered years ahead; Central Manager refuses one longer than it allows.
					</DialogDescription>
				</DialogHeader>
				<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-start`}>Starts (UTC)</Label>
						<Input
							id={`${id}-start`}
							ref={startRef}
							type="datetime-local"
							value={startsAt}
							onChange={(event) => {
								setStartsAt(event.target.value);
								setBadTime(event.target.validity.badInput || !!endRef.current?.validity.badInput);
							}}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-end`}>Ends (UTC)</Label>
						<Input
							id={`${id}-end`}
							ref={endRef}
							type="datetime-local"
							value={endsAt}
							onChange={(event) => {
								setEndsAt(event.target.value);
								setBadTime(event.target.validity.badInput || !!startRef.current?.validity.badInput);
							}}
						/>
					</div>
					<div className="flex flex-col gap-2 sm:col-span-2">
						<Label htmlFor={`${id}-reason`}>Reason</Label>
						<Textarea id={`${id}-reason`} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
					</div>
				</div>
				{(formError || mutation.isError) && (
					<p role="alert" className="text-sm text-destructive">{formError ?? describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending || unchanged}>
						{mutation.isPending ? 'Saving…' : unchanged ? 'No changes to save' : blackout ? 'Save' : 'Enter blackout'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function EndBlackoutDialog({ blackout, onClose }: { blackout: UpgradeBlackout; onClose: () => void }) {
	const mutation = useChangeBlackoutMutation();
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>End the blackout now?</AlertDialogTitle>
					<AlertDialogDescription asChild>
						<div className="max-h-[50vh] space-y-2 overflow-y-auto">
							<p>
								<span className="whitespace-nowrap">{formatUtc(blackout.startsAt)}</span> to{' '}
								<span className="whitespace-nowrap">{formatUtc(blackout.endsAt)}</span>: {blackout.reason}
							</p>
							<p>
								From now on it no longer moves or skips a cycle date. Dates it already moved stay where they are.
							</p>
						</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						className={buttonVariants({ variant: 'destructive' })}
						disabled={mutation.isPending}
						onClick={(event) => {
							event.preventDefault();
							mutation.mutate(withSession({ opened: blackout, end: true as const }), { onSuccess: onClose });
						}}
					>
						{mutation.isPending ? 'Ending…' : 'End the blackout'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
