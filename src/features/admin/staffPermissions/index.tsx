import { columnClass, PaddedTable } from '@/components/PaddedTable';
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
import { buttonVariants } from '@/components/ui/buttonVariants';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StaffUserCell } from '@/features/admin/apiToken/components/StaffUserCell';
import { formatStaffUserLabel, StaffUserPicker } from '@/features/admin/apiToken/components/StaffUserPicker';
import { StaffUserSummary } from '@/features/admin/apiToken/queries/staffUsers';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	GRANTABLE_PERMISSIONS,
	GrantablePermission,
	StaffPermissionGrant,
	staffPermissionGrantsQueryOptions,
	useGrantStaffPermissionMutation,
	useRemoveStaffPermissionMutation,
} from '@/features/admin/staffPermissions/staffPermissionsApi';
import { StaffRef } from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, usePaged } from '@/features/admin/upgrades/components/Pager';
import {
	ACTIONS_HEADER,
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { useCloudAuth } from '@/hooks/useAuth';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

const PERMISSION_LABELS: Record<GrantablePermission, string> = {
	'upgradePolicy:manage': 'Change upgrade policy',
	'upgrade:run': 'Run upgrades outside the cycle',
};

const PERMISSION_DESCRIPTIONS: Record<GrantablePermission, string> = {
	'upgradePolicy:manage': 'Releases, blackouts, exceptions, slots, tracks and the mode',
	'upgrade:run': 'With Change upgrade policy, also roll stage clusters back when pausing a release',
};

const isGrantable = (permission: string): permission is GrantablePermission =>
	Object.hasOwn(PERMISSION_LABELS, permission);

function PermissionName({ permission }: { permission: string }) {
	return (
		<span className="block">
			<span className="block">{isGrantable(permission) ? PERMISSION_LABELS[permission] : permission}</span>
			<span className="block font-mono text-xs text-muted-foreground">{permission}</span>
		</span>
	);
}

export function StaffPermissionsAdminPage() {
	const { user } = useCloudAuth();
	const query = useQuery(staffPermissionGrantsQueryOptions());
	const { data: grants, isLoading, isError, error } = query;
	const [granting, setGranting] = useState(false);
	const [removing, setRemoving] = useState<StaffPermissionGrant | null>(null);
	const headingId = useId();
	const refused = isError && refusedOutright(error);
	const editable = !refused && grants != null;
	useEffect(() => {
		if (!editable) {
			setGranting(false);
			setRemoving(null);
		}
	}, [editable]);
	// Newest grant first: the one just made, or the one to check after a role change.
	const sorted = [...(grants ?? [])].sort((a, b) => (b.grantedAt ?? '').localeCompare(a.grantedAt ?? ''));
	const paged = usePaged(sorted, LIST_PAGE_SIZE);

	if (!user) { return null; }
	const self: StaffUserSummary = { id: user.id, email: user.email, firstname: user.firstname, lastname: user.lastname };

	return (
		<div className="max-w-5xl space-y-6">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h1 id={headingId} className="text-2xl font-light">Staff Permissions</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						The two upgrade permissions, granted to one staff account on top of its role, newest first. A grant applies
						to the account's signed-in sessions, never to its staff API tokens, and only while the account keeps the
						role it had when granted.
					</p>
				</div>
				{editable && (
					<Button variant="submit" className="shrink-0 self-start" onClick={() => setGranting(true)}>
						<PlusIcon />
						Grant a permission
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!grants || refused)
				? <AdminLoadError what="the grants" error={error} permissions={['staffGrant:manage']} query={query} />
				: grants === null
				? <NotServedNotice what="staff permission grants" />
				: grants && (
					<>
						{isError && <RefreshFailedNotice what="the grants" query={query} />}
						{grants.length === 0
							? <p className="text-sm text-muted-foreground">No staff account holds a granted permission.</p>
							: (
								<>
									<PaddedTable aria-labelledby={headingId}>
										<TableHeader>
											<TableRow>
												<TableHead>Account</TableHead>
												<TableHead>Permission</TableHead>
												<TableHead>Applies in role</TableHead>
												<TableHead>Granted</TableHead>
												{editable && (
													<TableHead>
														<span className="sr-only">{ACTIONS_HEADER}</span>
													</TableHead>
												)}
											</TableRow>
										</TableHeader>
										<TableBody>
											{paged.visible.map((grant) => (
												<TableRow key={grant.id} aria-label={grant.id}>
													<TableCell className={columnClass({})}>
														<StaffUserCell userId={grant.userId} self={self} />
													</TableCell>
													<TableCell className={columnClass({})}>
														<PermissionName permission={grant.permission} />
													</TableCell>
													<TableCell className={columnClass({})}>{grant.role}</TableCell>
													<TableCell className={columnClass({})}>
														<span className="block">{formatUtc(grant.grantedAt)}</span>
														{grant.grantedBy && (
															<span className="block text-xs text-muted-foreground">
																by <StaffRef userId={grant.grantedBy} />
															</span>
														)}
													</TableCell>
													{editable && (
														<TableCell className={columnClass({ align: 'end' })}>
															<Button
																variant="destructiveGhost"
																size="sm"
																aria-label={`Remove ${grant.permission} from ${grant.userId}`}
																onClick={() => setRemoving(grant)}
															>
																Remove
															</Button>
														</TableCell>
													)}
												</TableRow>
											))}
										</TableBody>
									</PaddedTable>
									<Pager label="Grants" paged={paged} />
								</>
							)}
					</>
				)}
			{editable && granting && <GrantDialog self={self} grants={grants ?? []} onClose={() => setGranting(false)} />}
			{editable && removing && <RemoveDialog grant={removing} self={self} onClose={() => setRemoving(null)} />}
		</div>
	);
}

function GrantDialog({ self, grants, onClose }: {
	self: StaffUserSummary;
	grants: StaffPermissionGrant[];
	onClose: () => void;
}) {
	const id = useId();
	const mutation = useGrantStaffPermissionMutation();
	const [account, setAccount] = useState<StaffUserSummary | null>(null);
	const [permission, setPermission] = useState<GrantablePermission>('upgradePolicy:manage');
	// A grant holds in the role it was made in; granting again changes nothing, so a new role needs a removal first.
	const held = account
		? grants.find((grant) => grant.userId === account.id && grant.permission === permission)
		: undefined;
	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Grant a staff permission</DialogTitle>
					<DialogDescription>
						Only an active, verified Harper staff account whose role lacks the permission can be granted it.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-account`}>Staff account</Label>
						<StaffUserPicker
							id={`${id}-account`}
							value={account}
							onChange={setAccount}
							self={self}
							clearLabel="Choose another account"
							disabled={mutation.isPending}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-permission`}>Permission</Label>
						<Select value={permission} onValueChange={(value) => setPermission(value as GrantablePermission)}>
							<SelectTrigger id={`${id}-permission`} className="w-full" aria-describedby={`${id}-permission-help`}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{GRANTABLE_PERMISSIONS.map((option) => (
									<SelectItem key={option} value={option}>{PERMISSION_LABELS[option]}</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p id={`${id}-permission-help`} className="text-xs text-muted-foreground">
							<span className="font-mono">{permission}</span>: {PERMISSION_DESCRIPTIONS[permission]}.
						</p>
					</div>
					{held && (
						<p role="status" className="text-sm text-muted-foreground">
							{formatStaffUserLabel(account!, self.id)} already holds it, granted in the {held.role}{' '}
							role. To grant it in another role, remove it first.
						</p>
					)}
				</div>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button
						variant="submit"
						disabled={mutation.isPending || !account || !!held}
						onClick={() =>
							account && !held
							&& mutation.mutate(withSession({ userId: account.id, permission }), { onSuccess: onClose })}
					>
						{mutation.isPending ? 'Granting…' : held ? 'Already granted' : 'Grant'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RemoveDialog(
	{ grant, self, onClose }: { grant: StaffPermissionGrant; self: StaffUserSummary; onClose: () => void },
) {
	const mutation = useRemoveStaffPermissionMutation();
	const label = isGrantable(grant.permission) ? PERMISSION_LABELS[grant.permission] : grant.permission;
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove {label}?</AlertDialogTitle>
					<AlertDialogDescription asChild>
						<div className="space-y-3">
							<div className="rounded-md border p-3 text-foreground">
								<StaffUserCell userId={grant.userId} self={self} />
								<span className="mt-2 block font-mono text-xs text-muted-foreground">{grant.permission}</span>
							</div>
							<p>They lose it at their next request, unless their role holds it.</p>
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
							mutation.mutate(withSession({ grant }), { onSuccess: onClose });
						}}
					>
						{mutation.isPending ? 'Removing…' : 'Remove the permission'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
