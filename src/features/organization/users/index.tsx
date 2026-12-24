import { Loading } from '@/components/Loading';
import { SimpleBrowseDataTable } from '@/components/SimpleBrowseDataTable';
import { SubNavMenu } from '@/components/SubNavMenu';
import { Button } from '@/components/ui/button';
import { currentUserQueryKey, getCurrentUserQueryOptions } from '@/features/auth/queries/getCurrentUser';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { OrgPageLayout } from '@/features/organization/components/OrgPageLayout';
import { getOrganizationRolesQueryOptions } from '@/features/organization/queries/getOrganizationRoles';
import { dataTableColumns } from '@/features/organization/users/constants/tableDefinition';
import { AddUserModal } from '@/features/organization/users/modals/AddUserModal';
import { EditUserModal } from '@/features/organization/users/modals/EditUserModal';
import { collectOrgUsers, countOrgAdmins } from '@/features/organization/users/orgRoleMembers';
import { useOrganizationRolePermissions } from '@/hooks/usePermissions';
import { useRefreshClick } from '@/hooks/useRefreshClick';
import { SchemaUser } from '@/integrations/api/api.gen';
import type { User } from '@/integrations/api/api.patch';
import { Row } from '@/lib/table';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { PlusIcon, RefreshCwIcon } from 'lucide-react';
import { Suspense, useCallback, useMemo, useState } from 'react';

interface UsersPageParams {
	organizationId: string;
	orgUserId?: string;
}

export function OrgConfigUsersIndex() {
	const navigate = useNavigate();
	const router = useRouter();
	const queryClient = useQueryClient();
	const { organizationId, orgUserId }: UsersPageParams = useParams({ strict: false });
	const { update } = useOrganizationRolePermissions(organizationId);
	const {
		data: organizationRoles,
		refetch,
		isFetching,
		isRefetching,
	} = useSuspenseQuery(getOrganizationRolesQueryOptions(organizationId));
	const cloudUsers = useMemo(() => collectOrgUsers(organizationRoles), [organizationRoles]);
	const orgAdminCount = useMemo(() => countOrgAdmins(organizationRoles), [organizationRoles]);

	const selectedUser = useMemo(() => cloudUsers?.find((user) => user.id === orgUserId), [cloudUsers, orgUserId]);

	// Where Studio is, or is on its way to: an answer can arrive after you've gone somewhere else.
	const currentParams = useCallback(
		(): Partial<UsersPageParams> => router.matchRoutes(router.state.location).at(-1)?.params ?? {},
		[router],
	);

	const isEditModalOpen = !!orgUserId && !!selectedUser;

	const [isAddModalOpen, setIsAddModalOpen] = useState(false);
	const [sortTableDataParams] = useState({
		attribute: 'email',
		descending: false,
	});
	const sortingState = useMemo(
		() => [
			{
				desc: sortTableDataParams.descending,
				id: sortTableDataParams.attribute,
			},
		],
		[sortTableDataParams],
	);

	const onAddClicked = useCallback(() => {
		setIsAddModalOpen(true);
	}, [setIsAddModalOpen]);
	// Not `refetch`: a late call would read whichever organization the page shows by then, or one you've left since.
	const refreshList = useCallback(() => {
		const list = { queryKey: getOrganizationRolesQueryOptions(organizationId).queryKey, exact: true };
		// With the page closed, a read already on its way would otherwise finish, and its older list count as the new one.
		void queryClient.cancelQueries(list);
		void queryClient.invalidateQueries(list);
	}, [organizationId, queryClient]);
	const onUsedAdded = useCallback(() => {
		refreshList();
		setIsAddModalOpen(false);
	}, [refreshList, setIsAddModalOpen]);

	const onRowClick = useCallback(
		(rowData: Row<SchemaUser>) => {
			void navigate({ to: `/${organizationId}/users/${rowData.original.id}` });
		},
		[navigate, organizationId],
	);
	const closeEditModal = useCallback(() => {
		const current = currentParams();
		if (current.organizationId === organizationId && current.orgUserId === orgUserId) {
			void navigate({ to: `/${organizationId}/users` });
		}
	}, [currentParams, navigate, organizationId, orgUserId]);

	const onUserUpdated = useCallback(() => {
		refreshList();
		closeEditModal();
	}, [closeEditModal, refreshList]);

	const onLeft = useCallback(async () => {
		// You may have signed out by now, and someone else in. To them it's a removal like any other.
		if (authStore.getHeldAppUser() !== orgUserId) {
			onUserUpdated();
			return;
		}
		const signOutGeneration = authStore.getSignOutGeneration(OverallAppSignIn);
		const withoutThisOne = ({ [organizationId]: _left, ...roles }: User['roles'] = {}) => roles;
		for (const queryKey of [[organizationId], currentUserQueryKey]) {
			void queryClient.cancelQueries({ queryKey });
		}
		queryClient.setQueryData(
			getCurrentUserQueryOptions().queryKey,
			(user) => user && { ...user, roles: withoutThisOne(user.roles) },
		);
		// This page stays on screen until the next one is ready, and would read what's dropped below again.
		if (currentParams().organizationId === organizationId) {
			await navigate({ to: '/' });
		} else if (router.state.status === 'pending') {
			await new Promise<void>((resolve) => {
				const unsubscribe = router.subscribe('onResolved', () => {
					unsubscribe();
					resolve();
				});
			});
		}
		if (authStore.getSignOutGeneration(OverallAppSignIn) !== signOutGeneration) {
			return;
		}
		// Or Back would show the organization from memory.
		queryClient.removeQueries({ queryKey: [organizationId] });
		// For search and the account menu.
		const user = authStore.getConnectionById(OverallAppSignIn).user as User | null;
		authStore.updateUserForEntity(OverallAppSignIn, { roles: withoutThisOne(user?.roles) });
		void queryClient.prefetchQuery(getCurrentUserQueryOptions());
	}, [currentParams, navigate, onUserUpdated, organizationId, orgUserId, queryClient, router]);

	const onRefreshClick = useRefreshClick(refetch);

	return (
		<>
			<SubNavMenu />
			<OrgPageLayout>
				<Suspense fallback={<Loading className="flex flex-col items-center justify-center h-full" text="Loading..." />}>
					<SimpleBrowseDataTable<SchemaUser>
						data={cloudUsers}
						isFetching={isFetching || isRefetching}
						columns={dataTableColumns}
						onRowClick={onRowClick}
						sortingState={sortingState}
						filter={{ label: 'Filter users', placeholder: 'Filter by email, name, role or status' }}
						paginated
					>
						<Button
							variant="defaultOutline"
							onClick={onRefreshClick}
							accessKey="r"
							disabled={isFetching || isRefetching}
						>
							<RefreshCwIcon />{' '}
							<span className="hidden lg:inline-block">
								<u>R</u>efresh
							</span>
						</Button>
						{update && (
							<Button variant="positiveOutline" onClick={onAddClicked} accessKey="a" disabled={isAddModalOpen}>
								<PlusIcon />{' '}
								<span>
									<u>A</u>dd
								</span>
							</Button>
						)}
					</SimpleBrowseDataTable>
					{update && (
						<AddUserModal
							isModalOpen={isAddModalOpen}
							onChangesSaved={onUsedAdded}
							setIsModalOpen={setIsAddModalOpen}
						/>
					)}
					{isEditModalOpen && (
						<EditUserModal
							key={`${organizationId}/${selectedUser.id}`}
							closeModal={closeEditModal}
							data={selectedUser}
							isModalOpen={isEditModalOpen}
							onLeft={onLeft}
							onUserUpdated={onUserUpdated}
							orgUserCount={cloudUsers.length}
							orgAdminCount={orgAdminCount}
						/>
					)}
				</Suspense>
			</OrgPageLayout>
		</>
	);
}
