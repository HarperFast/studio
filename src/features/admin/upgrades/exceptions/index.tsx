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
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { ClusterSearch } from '@/features/admin/components/ClusterSearch';
import { OrganizationPicker } from '@/features/admin/grants/components/OrganizationPicker';
import {
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import {
	ExceptionFields,
	exceptionsQueryOptions,
	UpgradeException,
	useAddExceptionMutation,
	useChangeExceptionMutation,
} from '@/features/admin/upgrades/exceptions/exceptionsApi';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { useNow } from '@/features/admin/upgrades/useNow';
import { useStaffPermission } from '@/hooks/useAuth';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

/** Central manager applies a stay within the version's own major only. */
function describeStay(version: string | null) {
	return version ? `stay at or below ${version} (within ${version.split('.')[0]}.x)` : 'stay';
}

type Editing =
	| { kind: 'add' }
	| { kind: 'change' | 'confirm' | 'end'; exception: UpgradeException }
	| null;

export function ExceptionsAdminPage() {
	const { data: exceptions, isLoading, isError, error } = useQuery(exceptionsQueryOptions());
	const canManage = useStaffPermission('upgradePolicy:manage');
	const [editing, setEditing] = useState<Editing>(null);
	const [showEnded, setShowEnded] = useState(false);
	const showEndedId = useId();
	const refused = isError && refusedOutright(error);
	const editable = canManage && !refused && exceptions != null;
	useEffect(() => {
		if (!editable) { setEditing(null); }
	}, [editable]);
	const close = () => setEditing(null);
	const now = useNow();
	const isOverdue = (exception: UpgradeException) => !exception.endedAt && Date.parse(exception.reviewDueAt) <= now;
	const overdue = exceptions?.filter(isOverdue) ?? [];
	const listed = exceptions?.filter((exception) => showEnded || !exception.endedAt) ?? [];

	return (
		<div className="max-w-6xl space-y-6">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h1 className="text-2xl font-light">Exceptions</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						The only way to leave an organization or cluster out of automatic upgrades, or keep it at or below a
						version. Each must be confirmed again every review period, and none ends by itself.
					</p>
				</div>
				{editable && (
					<Button variant="submit" className="shrink-0" onClick={() => setEditing({ kind: 'add' })}>
						<PlusIcon />
						New exception
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!exceptions || refused)
				? <AdminLoadError what="the exceptions" error={error} permissions={['upgrade:read']} />
				: exceptions === null
				? <NotServedNotice what="exceptions" />
				: exceptions && (
					<>
						{isError && <RefreshFailedNotice what="the exceptions" />}
						<section aria-labelledby="overdue-exceptions-heading" className="space-y-2">
							<h2 id="overdue-exceptions-heading" className="text-lg font-light">
								Past their review date <span className="text-muted-foreground">({overdue.length})</span>
							</h2>
							{overdue.length === 0
								? <p className="text-sm text-muted-foreground">Every exception in force has been confirmed in time.</p>
								: (
									<ExceptionsTable
										exceptions={overdue}
										isOverdue={isOverdue}
										editable={editable}
										onAction={setEditing}
									/>
								)}
						</section>
						<section aria-labelledby="all-exceptions-heading" className="space-y-2">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<h2 id="all-exceptions-heading" className="text-lg font-light">
									All exceptions <span className="text-muted-foreground">({listed.length})</span>
								</h2>
								<div className="flex items-center gap-2">
									<Switch id={showEndedId} checked={showEnded} onCheckedChange={setShowEnded} />
									<Label htmlFor={showEndedId}>Show ended</Label>
								</div>
							</div>
							{listed.length === 0
								? <p className="text-sm text-muted-foreground">No exception is in force.</p>
								: (
									<ExceptionsTable
										exceptions={listed}
										isOverdue={isOverdue}
										editable={editable}
										onAction={setEditing}
									/>
								)}
						</section>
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

function ExceptionsTable({ exceptions, isOverdue, editable, onAction }: {
	exceptions: UpgradeException[];
	isOverdue: (exception: UpgradeException) => boolean;
	editable: boolean;
	onAction: (editing: Editing) => void;
}) {
	return (
		<div className="rounded-md bg-card dark:bg-black-dark">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Covers</TableHead>
						<TableHead>Kind</TableHead>
						<TableHead>Why</TableHead>
						<TableHead>Approved by</TableHead>
						<TableHead>Review due</TableHead>
						{editable && <TableHead />}
					</TableRow>
				</TableHeader>
				<TableBody>
					{exceptions.map((exception) => (
						<TableRow key={exception.id} aria-label={exception.id}>
							<TableCell className="align-top">
								<Link
									to="/admin/organizations/$organizationId"
									params={{ organizationId: exception.organizationId }}
									className="text-primary hover:underline dark:text-white"
								>
									{exception.organizationId}
								</Link>
								<span className="block text-xs text-muted-foreground">
									{exception.clusterId ? `cluster ${exception.clusterId}` : 'every cluster'}
								</span>
							</TableCell>
							<TableCell className="align-top">
								{exception.kind === 'stay' ? describeStay(exception.version) : exception.kind}
							</TableCell>
							<TableCell className="align-top whitespace-normal break-words">{exception.reason}</TableCell>
							<TableCell className="align-top">{exception.approvedBy}</TableCell>
							<TableCell className="align-top">
								<span className="block">{formatUtc(exception.reviewDueAt)}</span>
								{exception.endedAt
									? (
										<Badge variant="outline">
											ended {formatUtc(exception.endedAt)}
											{exception.endedBy ? ` by ${exception.endedBy}` : ''}
										</Badge>
									)
									: isOverdue(exception) && <Badge variant="warning">past review date</Badge>}
							</TableCell>
							{editable && (
								<TableCell className="align-top">
									{!exception.endedAt && (
										<div className="flex justify-end gap-1">
											<Button variant="ghost" size="sm" onClick={() => onAction({ kind: 'confirm', exception })}>
												Confirm
											</Button>
											<Button variant="ghost" size="sm" onClick={() => onAction({ kind: 'change', exception })}>
												Change
											</Button>
											<Button
												variant="destructiveGhost"
												size="sm"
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
			</Table>
		</div>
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
					<RadioGroup value={target} onValueChange={(value) => setTarget(value as typeof target)}>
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
						<Label htmlFor={`${id}-kind`}>Kind</Label>
						<Select value={kind} onValueChange={(value) => setKind(value as typeof kind)}>
							<SelectTrigger id={`${id}-kind`} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="exclude">Exclude: leave it out of automatic upgrades</SelectItem>
								<SelectItem value="stay">Stay: keep it at or below a version of the same major</SelectItem>
							</SelectContent>
						</Select>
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
						<Label htmlFor={`${id}-reason`}>Why</Label>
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

	const save = () => {
		const fields: ExceptionFields = {
			...(reason.trim() === exception.reason ? {} : { reason: reason.trim() }),
			...(approvedBy.trim() === exception.approvedBy ? {} : { approvedBy: approvedBy.trim() }),
			...(exception.kind !== 'stay' || version.trim() === (exception.version ?? '') ? {} : { version: version.trim() }),
		};
		if (Object.keys(fields).length === 0) { return onClose(); }
		mutation.mutate(withSession({ opened: exception, fields }), { onSuccess: onClose });
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Change the exception</DialogTitle>
					<DialogDescription>
						Only what you change is sent. Changing it does not confirm it: use Confirm for that.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					{exception.kind === 'stay' && (
						<div className="flex flex-col gap-2">
							<Label htmlFor={`${id}-version`}>Version</Label>
							<Input id={`${id}-version`} value={version} onChange={(event) => setVersion(event.target.value)} />
						</div>
					)}
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-reason`}>Why</Label>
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
					<Button variant="submit" onClick={save} disabled={mutation.isPending}>
						{mutation.isPending ? 'Saving…' : 'Save'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function ExceptionActionDialog({ action, exception, onClose }: {
	action: 'confirm' | 'end';
	exception: UpgradeException;
	onClose: () => void;
}) {
	const mutation = useChangeExceptionMutation();
	const covers = exception.clusterId
		? `cluster ${exception.clusterId}`
		: `every cluster of ${exception.organizationId}`;
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{action === 'confirm' ? 'Confirm this exception?' : 'End this exception?'}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{action === 'confirm'
							? `It keeps covering ${covers}, due for review again one review period from now.`
							: `It stops covering ${covers}. An ended exception cannot be changed or confirmed again.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && <ErrorLine error={mutation.error} />}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={mutation.isPending}
						onClick={(event) => {
							event.preventDefault();
							mutation.mutate(withSession({ opened: exception, action }), { onSuccess: onClose });
						}}
					>
						{mutation.isPending ? 'Saving…' : action === 'confirm' ? 'Confirm' : 'End'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
