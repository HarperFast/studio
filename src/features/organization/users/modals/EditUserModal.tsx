import { Loading } from '@/components/Loading';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useCancelUserInvite } from '@/features/organization/mutations/cancelUserInvite';
import { useRemoveUserFromOrganizationRole } from '@/features/organization/mutations/removeUserFromOrganizationRole';
import {
	memberRemovalMutationKey,
	roleMembershipMutationKey,
} from '@/features/organization/mutations/roleMembershipMutationKeys';
import { getOrganizationRolesQueryOptions } from '@/features/organization/queries/getOrganizationRoles';
import { OrgUserRoleCheckbox } from '@/features/organization/users/components/OrgUserRoleCheckbox';
import { RemoveUserFromOrgButton } from '@/features/organization/users/components/RemoveUserFromOrgButton';
import {
	ResendInviteButton,
	resendInviteMutationKey,
} from '@/features/organization/users/components/ResendInviteButton';
import { collectOrgUsers, countOrgAdmins } from '@/features/organization/users/orgRoleMembers';
import { getOrgUserRemovalPolicy, isAdminRoleName } from '@/features/organization/users/orgUserRemovalPolicy';
import { useCloudAuth } from '@/hooks/useAuth';
import { useOrganizationRolePermissions } from '@/hooks/usePermissions';
import { SchemaOrganizationRole, SchemaUser } from '@/integrations/api/api.gen';
import { keyBy } from '@/lib/keyBy';
import { shouldToastOwnFailure } from '@/react-query/queryClient';
import { useIsMutating, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { AxiosError } from 'axios';
import { TriangleAlertIcon } from 'lucide-react';
import { Suspense, useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';

let roleReads = 0;

export function EditUserModal({
	closeModal,
	data,
	isModalOpen,
	onUserUpdated,
	orgUserCount,
	orgAdminCount,
}: {
	closeModal: () => void;
	data: SchemaUser;
	isModalOpen: boolean;
	onUserUpdated: () => void;
	orgUserCount: number;
	orgAdminCount: number;
}) {
	const { organizationId }: { organizationId: string } = useParams({ strict: false });
	const auth = useCloudAuth();
	const { update, remove } = useOrganizationRolePermissions(organizationId);
	const isSelf = auth.user?.email === data.email;
	// `!isSelf` keeps a cancellation, which deletes the user, away from your own account.
	const isPendingInvite = data.status === 'PENDING' && !isSelf;
	const [changesMade, setChangesMade] = useState<boolean>(false);

	const removalPolicy = (roles: SchemaOrganizationRole[], userCount: number, adminCount: number) =>
		getOrgUserRemovalPolicy({
			canDelete: remove,
			isSelf,
			orgUserCount: userCount,
			adminCount,
			isAdmin: roles.some((role) => isAdminRoleName(role.roleName)),
			roleCount: roles.length,
		});
	const { canRemoveRoles, showRemovalAction, blockedReason } = removalPolicy(
		data.roles ?? [],
		orgUserCount,
		orgAdminCount,
	);

	const { mutateAsync: removeUserFromRole } = useRemoveUserFromOrganizationRole();
	const { mutateAsync: cancelUserInvite } = useCancelUserInvite(data.id);
	const queryClient = useQueryClient();
	const [isRemovingHere, setIsRemoving] = useState(false);
	const removalMutationKey = memberRemovalMutationKey(organizationId, data.id);
	// The key also covers a removal still running from before this dialog was reopened.
	const isRemoving = useIsMutating({ mutationKey: removalMutationKey }) > 0 || isRemovingHere;
	// Anyone's removal: unticking the only other admin while you're leaving would leave no admin.
	const isRemovingAnyone = useIsMutating({ mutationKey: memberRemovalMutationKey(organizationId) }) > 0;
	// Latched for the rest of the dialog: a resend that lands after the cancellation commits creates a new invitation.
	const [cancelStarted, setCancelStarted] = useState(false);
	// A resend still in flight could reach central manager after the cancellation.
	const isResending = useIsMutating({ mutationKey: resendInviteMutationKey(data.id) }) > 0;
	// A role change still in flight could land after the removal has read the roles.
	const isChangingRoles = useIsMutating({ mutationKey: roleMembershipMutationKey }) > 0;

	// The roles come from this org's roles payload (`collectOrgUsers`), so this never touches another
	// organization. A role that's already gone (404) counts as success, so a partial attempt can be retried.
	const unlinkOrgRoles = useCallback(async (roles: SchemaOrganizationRole[]) => {
		const results = await Promise.allSettled(
			roles.map((role) => removeUserFromRole({ userId: data.id, roleId: role.id })),
		);
		return results.flatMap((result) =>
			result.status === 'rejected' && (result.reason as AxiosError)?.response?.status !== 404 ? [result.reason] : []
		);
	}, [data.id, removeUserFromRole]);

	// Central manager checks your own roles on every unlink, so your admin role goes last: without it, dropping
	// whatever is left would be refused.
	const unlinkOwnOrgRoles = useCallback(async (roles: SchemaOrganizationRole[]) => {
		const failures = await unlinkOrgRoles(roles.filter((role) => !isAdminRoleName(role.roleName)));
		return failures.length > 0 ? failures : unlinkOrgRoles(roles.filter((role) => isAdminRoleName(role.roleName)));
	}, [unlinkOrgRoles]);

	const readOrgRoles = useCallback(async () => {
		const options = getOrganizationRolesQueryOptions(organizationId);
		const listUpdates = () => queryClient.getQueryState(options.queryKey)?.dataUpdateCount;
		// A poll already in flight may be older than this read, and would put the old list back after it.
		await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
		const updatesBefore = listUpdates();
		// An entry per read: a shared one could join an older read, or resolve with the old list if another cancels it.
		const orgRoles = await queryClient.fetchQuery({
			...options,
			queryKey: [...options.queryKey, `read ${++roleReads}`],
			gcTime: 0,
		});
		// A list that has moved on since is newer than this read, which could put back someone just dropped from it.
		if (listUpdates() === updatesBefore) {
			queryClient.setQueryData(options.queryKey, orgRoles);
		}
		return orgRoles;
	}, [queryClient, organizationId]);

	// A 403 also answers a user who accepted after this list loaded and now belongs to an org this admin can't
	// manage, so the fallback re-reads the member list and unlinks only roles the user still holds here as PENDING.
	const rolesStillPendingHere = useCallback(async () => {
		const member = collectOrgUsers(await readOrgRoles()).find((user) => user.id === data.id);
		return member?.status === 'PENDING' ? member.roles : [];
	}, [readOrgRoles, data.id]);

	// Out of the list now rather than when the refetch lands, so the table row stops offering Resend.
	const dropFromMemberList = useCallback(() => {
		queryClient.setQueryData(
			getOrganizationRolesQueryOptions(organizationId).queryKey,
			(roles) =>
				roles?.map((role) => ({
					...role,
					userIds: (role.userIds ?? []).filter((id) => id !== data.id),
					users: role.users?.filter((user) => user?.id !== data.id),
				})),
		);
	}, [queryClient, organizationId, data.id]);

	const { mutate: removeFromOrg } = useMutation({
		mutationKey: removalMutationKey,
		mutationFn: async () => {
			const notRemoved = isSelf
				? 'Something went wrong leaving the organization. Please try again.'
				: `Couldn’t remove ${data.email} from the organization. Please try again.`;
			try {
				// Not `data.roles`: the checkboxes save a role without refreshing the polled list it came from.
				const orgRoles = await readOrgRoles();
				const members = collectOrgUsers(orgRoles);
				const member = members.find((user) => user.id === data.id);
				if (member && removalPolicy(member.roles, members.length, countOrgAdmins(orgRoles)).blockedReason) {
					// The read refreshed the page's list too, so this dialog now shows why.
					return;
				}
				const roles = member?.roles ?? [];
				const failures = await (isSelf ? unlinkOwnOrgRoles(roles) : unlinkOrgRoles(roles));
				if (failures.some(shouldToastOwnFailure)) {
					toast.error(notRemoved);
				} else if (failures.length === 0) {
					toast.success(
						isSelf
							? 'You’ve left the organization.'
							: `${data.email} was removed from the organization.`,
					);
				}
			} catch {
				toast.error(notRemoved, {
					description: `${isSelf ? 'Your' : 'Their'} current roles couldn’t be read, so none of them were removed.`,
				});
			} finally {
				setIsRemoving(false);
			}
			// Refetch either way so the list reflects whatever actually changed, then close.
			onUserUpdated();
		},
	});

	const onRemoveFromOrg = useCallback(() => {
		// `isChangingRoles` disables the button only once React re-renders, so a click may already be queued.
		if (queryClient.isMutating({ mutationKey: roleMembershipMutationKey }) === 0) {
			setIsRemoving(true);
			removeFromOrg();
		}
	}, [queryClient, removeFromOrg]);

	// Not `unlinkOrgRoles`: that leaves the PENDING user holding the email's account claim, so a later
	// sign-up with the address would still resolve to this invitation.
	const onCancelInvite = useCallback(async () => {
		setIsRemoving(true);
		setCancelStarted(true);
		const notPending = `The invitation to ${data.email} is no longer pending. It was accepted or already cancelled.`;
		let removedHere = false;
		try {
			const outcome = await cancelUserInvite({ userId: data.id });
			if (outcome === 'cancelled') {
				removedHere = true;
				toast.success(`The invitation to ${data.email} was cancelled.`);
			} else if (outcome === 'not-pending') {
				toast.info(notPending);
			} else {
				const roles = await rolesStillPendingHere();
				if (roles.length === 0) {
					toast.info(notPending);
				} else {
					const failures = await unlinkOrgRoles(roles);
					if (failures.some(shouldToastOwnFailure)) {
						toast.error(`Couldn’t cancel the invitation to ${data.email}. Please try again.`);
					} else if (failures.length === 0) {
						removedHere = true;
						toast.success(`The invitation to ${data.email} was removed from this organization.`, {
							description: 'They’re most likely also invited to an organization you don’t manage. Until that '
								+ 'invitation is accepted or cancelled, they can’t be invited here again.',
						});
					}
				}
			}
		} catch (error) {
			if (shouldToastOwnFailure(error)) {
				toast.error(`Couldn’t cancel the invitation to ${data.email}. Please try again.`);
			}
		}
		setIsRemoving(false);
		onUserUpdated();
		// After closing: dropping the user while this dialog is still open for them would unmount it under the URL.
		if (removedHere) {
			dropFromMemberList();
		}
	}, [cancelUserInvite, rolesStillPendingHere, unlinkOrgRoles, dropFromMemberList, data.id, data.email, onUserUpdated]);

	return (
		// Not dismissable mid-removal: the latch above would go with it, and the removal's closing navigation
		// could then shut another user's dialog.
		<Dialog onOpenChange={isRemoving ? undefined : changesMade ? onUserUpdated : closeModal} open={isModalOpen}>
			<DialogContent resizable>
				<DialogHeader>
					<DialogTitle>{update ? 'Edit ' : 'View '} {data.email} {isSelf ? '(yourself)' : ''}</DialogTitle>
				</DialogHeader>

				{update && (
					<DialogDescription>
						{isPendingInvite
							? 'This invitation hasn’t been accepted yet, so its role can’t be changed.'
								+ (showRemovalAction ? ' To invite them with a different role, cancel it and invite them again.' : '')
							: `Use the checkboxes to change which roles ${isSelf ? 'you have' : 'this user has'}.`
								+ (showRemovalAction
									? isSelf
										? ' To leave the organization entirely, use the button below.'
										: ' To remove this user from the organization entirely, use the button below.'
									: '')}
					</DialogDescription>
				)}

				{/* The role list loads behind its own boundary so the dialog opens (and stays closeable) immediately. */}
				<Suspense fallback={<Loading centered text="Loading roles…" className="flex-1 min-h-0" />}>
					<EditUserRolesList
						data={data}
						organizationId={organizationId}
						// Central manager refuses to add a role to a pending user, and unchecking its only role would
						// orphan the invitation (see onCancelInvite), so a pending invitation's role is read-only.
						update={update && !isPendingInvite && !isRemoving && !isRemovingAnyone}
						canRemove={canRemoveRoles}
						setChangesMade={setChangesMade}
					/>
				</Suspense>

				{/* Pending users haven't accepted their invite yet — offer the same resend action as the users table row. */}
				{data.status === 'PENDING' && (
					<div className="border-t border-border pt-4">
						<ResendInviteButton user={data} disabled={cancelStarted} />
					</div>
				)}

				{showRemovalAction && (
					<div className="border-t border-border pt-4">
						<RemoveUserFromOrgButton
							kind={isPendingInvite ? 'cancel-invite' : isSelf ? 'leave' : 'remove'}
							isPending={isRemoving}
							disabled={isPendingInvite ? isResending : isChangingRoles}
							onConfirm={isPendingInvite ? onCancelInvite : onRemoveFromOrg}
						/>
					</div>
				)}

				{blockedReason && (
					<p className="flex items-start gap-2 text-sm text-muted-foreground border border-amber-500/50 rounded-md p-3">
						<TriangleAlertIcon className="size-4 text-amber-500 shrink-0 mt-0.5" />
						<span>
							{blockedReason === 'sole-member'
								? `You’re the only member of this organization, so you can’t remove your roles or leave — it would be `
									+ `left with no one to manage it. If you no longer need this organization, terminate its clusters, then `
									+ `delete the organization from the ⋯ menu on the Organizations page.`
								: `You’re the only admin of this organization, so you can’t remove your roles or leave — it would be left `
									+ `with no one who can manage its members, roles, or clusters. Give another member the admin role first, `
									+ `then you can step back.`}
						</span>
					</p>
				)}
			</DialogContent>
		</Dialog>
	);
}

function EditUserRolesList({
	data,
	organizationId,
	update,
	canRemove,
	setChangesMade,
}: {
	data: SchemaUser;
	organizationId: string;
	update: boolean;
	canRemove: boolean;
	setChangesMade: (value: boolean) => void;
}) {
	const { data: orgRoles } = useSuspenseQuery(getOrganizationRolesQueryOptions(organizationId));
	const selectedRoles = useMemo(() => data.roles ? keyBy(data.roles, 'id') : {}, [data]);

	return (
		<div className="flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto">
			{orgRoles.map((orgRole) => (
				<OrgUserRoleCheckbox
					key={orgRole.id}
					readOnly={!update}
					canRemove={canRemove}
					data={data}
					orgRole={orgRole}
					selectedRoles={selectedRoles}
					setChangesMade={setChangesMade}
				/>
			))}
		</div>
	);
}
