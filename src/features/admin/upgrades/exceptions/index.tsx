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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { ClusterSearch } from '@/features/admin/components/ClusterSearch';
import { OrganizationPicker } from '@/features/admin/grants/components/OrganizationPicker';
import { ClusterRef, IdLine, OrganizationRef, StaffRef } from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, usePaged } from '@/features/admin/upgrades/components/Pager';
import {
	ACTIONS_HEADER,
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { ViewFilter } from '@/features/admin/upgrades/components/ViewFilter';
import {
	ExceptionFields,
	exceptionsQueryOptions,
	UpgradeException,
	useAddExceptionMutation,
	useChangeExceptionMutation,
} from '@/features/admin/upgrades/exceptions/exceptionsApi';
import { ExceptionView } from '@/features/admin/upgrades/searchParams';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { useNow } from '@/features/admin/upgrades/useNow';
import { useStaffPermission } from '@/hooks/useAuth';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

/** Central manager applies a stay within the version's own major only. */
function describeStay(version: string | null) {
	return version ? `Stay at or below ${version} (${version.split('.')[0]}.x only)` : 'Stay';
}

const describeKind = (exception: UpgradeException) =>
	exception.kind === 'stay'
		? describeStay(exception.version)
		: exception.kind === 'exclude'
		? 'Exclude from automatic upgrades'
		: exception.kind;

/** What an exception covers: its organization, and one cluster of it or every cluster. */
function Covers({ exception }: { exception: UpgradeException }) {
	return (
		<span className="block space-y-1">
			<OrganizationRef organizationId={exception.organizationId} />
			{exception.clusterId
				? <ClusterRef organizationId={exception.organizationId} clusterId={exception.clusterId} />
				: <span className="block text-xs text-muted-foreground">Every cluster</span>}
		</span>
	);
}

type Editing =
	| { kind: 'add' }
	| { kind: 'change' | 'confirm' | 'end'; exception: UpgradeException }
	| null;

export function ExceptionsAdminPage() {
	const query = useQuery(exceptionsQueryOptions());
	const { data: exceptions, isLoading, isError, error } = query;
	const search = useSearch({ strict: false }) as { show?: ExceptionView; exception?: string };
	const canManage = useStaffPermission('upgradePolicy:manage');
	const [editing, setEditing] = useState<Editing>(null);
	const [view, setView] = useState<ExceptionView>(search.show ?? (search.exception ? 'all' : 'active'));
	const [only, setOnly] = useState(search.exception ?? null);
	// A link followed while the page is open (Back, or another exception's link) replaces what it shows.
	const [linked, setLinked] = useState({ show: search.show, exception: search.exception });
	if (linked.show !== search.show || linked.exception !== search.exception) {
		setLinked({ show: search.show, exception: search.exception });
		setView(search.show ?? (search.exception ? 'all' : 'active'));
		setOnly(search.exception ?? null);
	}
	const headingId = useId();
	const refused = isError && refusedOutright(error);
	const editable = canManage && !refused && exceptions != null;
	useEffect(() => {
		if (!editable) { setEditing(null); }
	}, [editable]);
	const close = () => setEditing(null);
	const now = useNow();
	const isOverdue = (exception: UpgradeException) => !exception.endedAt && Date.parse(exception.reviewDueAt) <= now;
	const counts = {
		overdue: exceptions?.filter(isOverdue).length ?? 0,
		active: exceptions?.filter((exception) => !exception.endedAt).length ?? 0,
		ended: exceptions?.filter((exception) => exception.endedAt).length ?? 0,
		all: exceptions?.length ?? 0,
	};
	const shown = (exceptions ?? [])
		.filter((exception) =>
			only
				? exception.id === only
				: view === 'all' || (view === 'overdue'
					? isOverdue(exception)
					: view === 'active'
					? !exception.endedAt
					: !!exception.endedAt)
		)
		// What needs a decision first: the soonest review among those in force, then the latest ended.
		.sort((a, b) =>
			Number(!!a.endedAt) - Number(!!b.endedAt)
			|| (a.endedAt && b.endedAt
				? b.endedAt.localeCompare(a.endedAt)
				: Date.parse(a.reviewDueAt) - Date.parse(b.reviewDueAt))
		);
	const paged = usePaged(shown, LIST_PAGE_SIZE, `${view}:${only}`);

	return (
		<div className="max-w-6xl space-y-6">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h1 id={headingId} className="text-2xl font-light">Exceptions</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						The only way to leave an organization or cluster out of automatic upgrades, or keep it at or below a
						version. Confirm each again every review period; none ends by itself.
					</p>
				</div>
				{editable && (
					<Button
						variant="submit"
						className="shrink-0 self-start"
						onClick={() => setEditing({ kind: 'add' })}
					>
						<PlusIcon />
						New exception
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!exceptions || refused)
				? <AdminLoadError what="the exceptions" error={error} permissions={['upgrade:read']} query={query} />
				: exceptions === null
				? <NotServedNotice what="exceptions" />
				: exceptions && (
					<>
						{isError && <RefreshFailedNotice what="the exceptions" query={query} />}
						{only
							? (
								<div className="flex flex-wrap items-center gap-2 text-sm">
									<span>
										Showing exception <span className="font-mono text-xs">{only}</span> only.
									</span>
									<Button variant="outline" size="sm" onClick={() => setOnly(null)}>Show all exceptions</Button>
								</div>
							)
							: (
								<ViewFilter<ExceptionView>
									label="Exceptions to show"
									value={view}
									onChange={setView}
									options={[
										['overdue', `Past their review date (${counts.overdue})`],
										['active', `In force (${counts.active})`],
										['ended', `Ended (${counts.ended})`],
										['all', `All (${counts.all})`],
									]}
								/>
							)}
						{shown.length === 0
							? (
								<p className="text-sm text-muted-foreground">
									{only
										? 'No exception has that id; it may have been removed.'
										: exceptions.length === 0
										? 'No exception was ever set.'
										: view === 'overdue'
										? 'No exception is past its review date.'
										: view === 'active'
										? 'No exception is in force.'
										: 'No exception has ended.'}
								</p>
							)
							: (
								<>
									<ExceptionsTable
										labelledBy={headingId}
										exceptions={paged.visible}
										isOverdue={isOverdue}
										editable={editable}
										onAction={setEditing}
									/>
									<Pager label="Exceptions" paged={paged} />
								</>
							)}
					</>
				)}
			{editable && editing?.kind === 'add' && <NewExceptionDialog onClose={close} />}
			{editable && editing?.kind === 'change' && (
				<ChangeExceptionDialog
					exception={editing.exception}
					onClose={close}
				/>
			)}
			{editable && (editing?.kind === 'confirm' || editing?.kind === 'end') && (
				<ExceptionActionDialog action={editing.kind} exception={editing.exception} onClose={close} />
			)}
		</div>
	);
}

function ExceptionsTable({ labelledBy, exceptions, isOverdue, editable, onAction }: {
	labelledBy: string;
	exceptions: UpgradeException[];
	isOverdue: (exception: UpgradeException) => boolean;
	editable: boolean;
	onAction: (editing: Editing) => void;
}) {
	return (
		<PaddedTable aria-labelledby={labelledBy}>
			<TableHeader>
				<TableRow>
					<TableHead>Covers</TableHead>
					<TableHead>Type</TableHead>
					<TableHead>Reason</TableHead>
					<TableHead>Approved by</TableHead>
					<TableHead>Review due</TableHead>
					{editable && (
						<TableHead>
							<span className="sr-only">{ACTIONS_HEADER}</span>
						</TableHead>
					)}
				</TableRow>
			</TableHeader>
			<TableBody>
				{exceptions.map((exception) => (
					<TableRow key={exception.id} aria-label={exception.id}>
						<TableCell className={columnClass({})}>
							<Covers exception={exception} />
						</TableCell>
						<TableCell className={columnClass({})}>
							<span className="block">{describeKind(exception)}</span>
							<IdLine id={exception.id} />
						</TableCell>
						<TableCell className={columnClass({ wrap: 'words' })}>
							<WrappedText>{exception.reason}</WrappedText>
						</TableCell>
						<TableCell className={columnClass({ wrap: 'words' })}>
							<WrappedText>{exception.approvedBy}</WrappedText>
						</TableCell>
						<TableCell className={columnClass({})}>
							<span className="block">{formatUtc(exception.reviewDueAt)}</span>
							{exception.endedAt
								? (
									<span className="block text-xs text-muted-foreground">
										<Badge variant="outline">Ended</Badge> {formatUtc(exception.endedAt)}
										{exception.endedBy && (
											<>
												{' by '}
												<StaffRef userId={exception.endedBy} />
											</>
										)}
									</span>
								)
								: isOverdue(exception)
								? <Badge variant="warning">Past review date</Badge>
								: exception.confirmedAt && (
									<span className="block text-xs text-muted-foreground">
										Confirmed {formatUtc(exception.confirmedAt)}
										{exception.confirmedBy && (
											<>
												{' by '}
												<StaffRef userId={exception.confirmedBy} />
											</>
										)}
									</span>
								)}
						</TableCell>
						{editable && (
							<TableCell className={columnClass({ align: 'end' })}>
								{!exception.endedAt && (
									<div className="flex justify-end gap-1">
										<Button
											variant="ghost"
											size="sm"
											aria-label={`Confirm exception ${exception.id}`}
											onClick={() => onAction({ kind: 'confirm', exception })}
										>
											Confirm
										</Button>
										<Button
											variant="ghost"
											size="sm"
											aria-label={`Change exception ${exception.id}`}
											onClick={() => onAction({ kind: 'change', exception })}
										>
											Change
										</Button>
										<Button
											variant="destructiveGhost"
											size="sm"
											aria-label={`End exception ${exception.id}`}
											onClick={() => onAction({ kind: 'end', exception })}
										>
											End
										</Button>
									</div>
								)}
							</TableCell>
						)}
					</TableRow>
				))}
			</TableBody>
		</PaddedTable>
	);
}

function ErrorLine({ error }: { error: unknown }) {
	return <p role="alert" className="text-sm text-destructive">{describeError(error).message}</p>;
}

function NewExceptionDialog({ onClose }: { onClose: () => void }) {
	const id = useId();
	const mutation = useAddExceptionMutation();
	const [target, setTarget] = useState<'organization' | 'cluster'>('organization');
	const [organizationId, setOrganizationId] = useState('');
	const [cluster, setCluster] = useState<{ clusterId: string; organizationId: string; label: string } | null>(null);
	const [kind, setKind] = useState<'exclude' | 'stay'>('exclude');
	const [version, setVersion] = useState('');
	const [reason, setReason] = useState('');
	const [approvedBy, setApprovedBy] = useState('');
	const [formError, setFormError] = useState<string | null>(null);

	const save = () => {
		const organization = target === 'cluster' ? cluster?.organizationId : organizationId;
		if (!organization) { return setFormError(target === 'cluster' ? 'Pick the cluster.' : 'Pick the organization.'); }
		if (kind === 'stay' && !version.trim()) { return setFormError('Name the version it stays at or below.'); }
		if (!reason.trim() || !approvedBy.trim()) { return setFormError('Say why, and who approved it.'); }
		setFormError(null);
		mutation.mutate(
			withSession({
				exception: {
					organizationId: organization,
					...(target === 'cluster' && cluster ? { clusterId: cluster.clusterId } : {}),
					kind,
					...(kind === 'stay' ? { version: version.trim() } : {}),
					reason: reason.trim(),
					approvedBy: approvedBy.trim(),
				},
			}),
			{ onSuccess: onClose },
		);
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>New exception</DialogTitle>
					<DialogDescription>
						It is due for review after the review period, and staff are reminded from then until someone confirms or
						ends it.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					<RadioGroup
						aria-label="What the exception covers"
						value={target}
						onValueChange={(value) => setTarget(value as typeof target)}
					>
						<div className="flex items-center gap-2">
							<RadioGroupItem id={`${id}-organization`} value="organization" />
							<Label htmlFor={`${id}-organization`}>A whole organization</Label>
						</div>
						<div className="flex items-center gap-2">
							<RadioGroupItem id={`${id}-cluster`} value="cluster" />
							<Label htmlFor={`${id}-cluster`}>One cluster</Label>
						</div>
					</RadioGroup>
					{target === 'organization'
						? (
							<div className="flex flex-col gap-2">
								<Label htmlFor={`${id}-org`}>Organization</Label>
								<OrganizationPicker id={`${id}-org`} value={organizationId} onChange={setOrganizationId} />
							</div>
						)
						: cluster
						? (
							<div className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm">
								<span>{cluster.label}</span>
								<Button variant="ghost" size="sm" onClick={() => setCluster(null)}>Change</Button>
							</div>
						)
						: (
							<ClusterSearch
								onPick={(match) =>
									setCluster({
										clusterId: match.clusterId,
										organizationId: match.organizationId,
										label: `${match.clusterName} (${match.clusterId}), ${match.organizationName}`,
									})}
							/>
						)}
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-kind`}>Type</Label>
						<Select value={kind} onValueChange={(value) => setKind(value as typeof kind)}>
							<SelectTrigger id={`${id}-kind`} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="exclude">Exclude</SelectItem>
								<SelectItem value="stay">Stay at or below a version</SelectItem>
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							{kind === 'exclude'
								? 'Leaves it out of automatic upgrades altogether.'
								: 'Keeps it at or below a version of the same major; other majors upgrade as usual.'}
						</p>
					</div>
					{kind === 'stay' && (
						<div className="flex flex-col gap-2">
							<Label htmlFor={`${id}-version`}>Version</Label>
							<Input
								id={`${id}-version`}
								value={version}
								placeholder="5.3.4"
								onChange={(event) => setVersion(event.target.value)}
							/>
							<p className="text-xs text-muted-foreground">
								It caps clusters of that major only: a stay at 5.3.4 leaves 6.x clusters to upgrade as usual.
							</p>
						</div>
					)}
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-reason`}>Reason</Label>
						<Textarea id={`${id}-reason`} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-approved`}>Approved by</Label>
						<Input id={`${id}-approved`} value={approvedBy} onChange={(event) => setApprovedBy(event.target.value)} />
					</div>
				</div>
				{(formError || mutation.isError) && <ErrorLine error={formError ?? mutation.error} />}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending}>
						{mutation.isPending ? 'Saving…' : 'Set exception'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function ChangeExceptionDialog({ exception: opened, onClose }: { exception: UpgradeException; onClose: () => void }) {
	const id = useId();
	const mutation = useChangeExceptionMutation();
	const [exception] = useState(opened);
	const [reason, setReason] = useState(exception.reason);
	const [approvedBy, setApprovedBy] = useState(exception.approvedBy);
	const [version, setVersion] = useState(exception.version ?? '');
	const fields: ExceptionFields = {
		...(reason.trim() === exception.reason ? {} : { reason: reason.trim() }),
		...(approvedBy.trim() === exception.approvedBy ? {} : { approvedBy: approvedBy.trim() }),
		...(exception.kind !== 'stay' || version.trim() === (exception.version ?? '') ? {} : { version: version.trim() }),
	};
	const unchanged = Object.keys(fields).length === 0;

	const save = () => {
		if (unchanged) { return; }
		mutation.mutate(withSession({ opened: exception, fields }), { onSuccess: onClose });
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>Change the exception</DialogTitle>
					<DialogDescription>
						Only what you change is sent. Changing it does not confirm it: use Confirm for that.
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-1 rounded-md border p-3 text-sm">
					<Covers exception={exception} />
					<span className="block">{describeKind(exception)}</span>
				</div>
				<div className="flex flex-col gap-4">
					{exception.kind === 'stay' && (
						<div className="flex flex-col gap-2">
							<Label htmlFor={`${id}-version`}>Version</Label>
							<Input id={`${id}-version`} value={version} onChange={(event) => setVersion(event.target.value)} />
						</div>
					)}
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-reason`}>Reason</Label>
						<Textarea id={`${id}-reason`} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-approved`}>Approved by</Label>
						<Input id={`${id}-approved`} value={approvedBy} onChange={(event) => setApprovedBy(event.target.value)} />
					</div>
				</div>
				{mutation.isError && <ErrorLine error={mutation.error} />}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending || unchanged}>
						{mutation.isPending ? 'Saving…' : unchanged ? 'No changes to save' : 'Save'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** When a confirmation made now would be due again: the review period in force, or `null` if it is not known. */
function nextReview(now: number, settings: Record<string, unknown> | undefined) {
	const days = settings?.exceptionReviewDays;
	const due = typeof days === 'number' && days > 0 ? new Date(now + days * 86_400_000) : null;
	return due && Number.isFinite(due.getTime()) ? due.toISOString() : null;
}

function ExceptionActionDialog({ action, exception, onClose }: {
	action: 'confirm' | 'end';
	exception: UpgradeException;
	onClose: () => void;
}) {
	const mutation = useChangeExceptionMutation();
	const { data: settings } = useQuery(upgradeSettingsQueryOptions());
	const now = useNow();
	const due = nextReview(now, settings?.settings);
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{action === 'confirm' ? 'Confirm this exception?' : 'End this exception?'}
					</AlertDialogTitle>
					<AlertDialogDescription asChild>
						<div className="max-h-[50vh] space-y-3 overflow-y-auto">
							<div className="space-y-1 rounded-md border p-3 text-foreground">
								<Covers exception={exception} />
								<span className="block">{describeKind(exception)}</span>
								<span className="block text-muted-foreground">{exception.reason}</span>
								<IdLine id={exception.id} />
							</div>
							<p>
								{action === 'confirm'
									? `It keeps covering them, due for review again ${
										due ? `on ${formatUtc(due)}` : 'one review period from now'
									}.`
									: 'It stops covering them, so they upgrade with their next cycle. An ended exception cannot be changed or confirmed again.'}
							</p>
						</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && <ErrorLine error={mutation.error} />}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						className={action === 'end' ? buttonVariants({ variant: 'destructive' }) : undefined}
						disabled={mutation.isPending}
						onClick={(event) => {
							event.preventDefault();
							mutation.mutate(withSession({ opened: exception, action }), { onSuccess: onClose });
						}}
					>
						{mutation.isPending ? 'Saving…' : action === 'confirm' ? 'Confirm' : 'End the exception'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
