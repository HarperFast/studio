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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StaffUserCell } from '@/features/admin/apiToken/components/StaffUserCell';
import { StaffUserPicker } from '@/features/admin/apiToken/components/StaffUserPicker';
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
import {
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

const PERMISSION_DESCRIPTIONS: Record<GrantablePermission, string> = {
	'upgradePolicy:manage': 'Change upgrade policy: releases, blackouts, exceptions, slots, tracks and the mode',
	'upgrade:run':
		'Run upgrades outside the cycle; with upgradePolicy:manage, also roll stage clusters back when pausing a release',
};

const describePermission = (permission: string) =>
	Object.hasOwn(PERMISSION_DESCRIPTIONS, permission)
		? PERMISSION_DESCRIPTIONS[permission as GrantablePermission]
		: permission;

export function StaffPermissionsAdminPage() {
	const { user } = useCloudAuth();
	const { data: grants, isLoading, isError, error } = useQuery(staffPermissionGrantsQueryOptions());
	const [granting, setGranting] = useState(false);
	const [removing, setRemoving] = useState<StaffPermissionGrant | null>(null);
	const refused = isError && refusedOutright(error);
	const editable = !refused && grants != null;
	useEffect(() => {
		if (!editable) {
			setGranting(false);
			setRemoving(null);
		}
	}, [editable]);

	if (!user) { return null; }
	const self: StaffUserSummary = { id: user.id, email: user.email, firstname: user.firstname, lastname: user.lastname };

	return (
		<div className="max-w-5xl space-y-6">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h1 className="text-2xl font-light">Staff Permissions</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						The two upgrade permissions, granted to one staff account on top of its role. A grant applies to the
						account's signed-in sessions, never to its staff API tokens, and only while the account keeps the role it
						had when granted.
					</p>
				</div>
				{editable && (
					<Button variant="submit" className="shrink-0" onClick={() => setGranting(true)}>
						<PlusIcon />
						Grant a permission
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!grants || refused)
				? <AdminLoadError what="the grants" error={error} permissions={['staffGrant:manage']} />
				: grants === null
				? <NotServedNotice what="staff permission grants" />
				: grants && (
					<>
						{isError && <RefreshFailedNotice what="the grants" />}
						{grants.length === 0
							? <p className="text-sm text-muted-foreground">No staff account holds a granted permission.</p>
							: (
								<div className="rounded-md bg-card dark:bg-black-dark">
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>Account</TableHead>
												<TableHead>Permission</TableHead>
												<TableHead>In role</TableHead>
												<TableHead>Granted</TableHead>
												{editable && <TableHead />}
											</TableRow>
										</TableHeader>
										<TableBody>
											{grants.map((grant) => (
												<TableRow key={grant.id} aria-label={grant.id}>
													<TableCell className="align-top">
														<StaffUserCell userId={grant.userId} self={self} />
													</TableCell>
													<TableCell className="align-top">
														<span className="block font-mono text-xs">{grant.permission}</span>
														<span className="block text-xs text-muted-foreground">
															{describePermission(grant.permission)}
														</span>
													</TableCell>
													<TableCell className="align-top">{grant.role}</TableCell>
													<TableCell className="align-top text-sm">
														<span className="block">{formatUtc(grant.grantedAt)}</span>
														{grant.grantedBy && (
															<span className="block text-xs text-muted-foreground">by {grant.grantedBy}</span>
														)}
													</TableCell>
													{editable && (
														<TableCell className="align-top text-right">
															<Button variant="destructiveGhost" size="sm" onClick={() => setRemoving(grant)}>
																Remove
															</Button>
														</TableCell>
													)}
												</TableRow>
											))}
										</TableBody>
									</Table>
								</div>
							)}
					</>
				)}
			{editable && granting && <GrantDialog self={self} onClose={() => setGranting(false)} />}
			{editable && removing && <RemoveDialog grant={removing} onClose={() => setRemoving(null)} />}
		</div>
	);
}

function GrantDialog({ self, onClose }: { self: StaffUserSummary; onClose: () => void }) {
	const id = useId();
	const mutation = useGrantStaffPermissionMutation();
	const [account, setAccount] = useState<StaffUserSummary | null>(null);
	const [permission, setPermission] = useState<GrantablePermission>('upgradePolicy:manage');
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
							disabled={mutation.isPending}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-permission`}>Permission</Label>
						<Select value={permission} onValueChange={(value) => setPermission(value as GrantablePermission)}>
							<SelectTrigger id={`${id}-permission`} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{GRANTABLE_PERMISSIONS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">{PERMISSION_DESCRIPTIONS[permission]}.</p>
					</div>
				</div>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button
						variant="submit"
						disabled={mutation.isPending || !account}
						onClick={() =>
							account && mutation.mutate(withSession({ userId: account.id, permission }), { onSuccess: onClose })}
					>
						{mutation.isPending ? 'Granting…' : 'Grant'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RemoveDialog({ grant, onClose }: { grant: StaffPermissionGrant; onClose: () => void }) {
	const mutation = useRemoveStaffPermissionMutation();
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove {grant.permission}?</AlertDialogTitle>
					<AlertDialogDescription>
						{grant.userId} loses it at their next request, unless their role holds it.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={mutation.isPending}
						onClick={(event) => {
							event.preventDefault();
							mutation.mutate(withSession({ grant }), { onSuccess: onClose });
						}}
					>
						{mutation.isPending ? 'Removing…' : 'Remove'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
