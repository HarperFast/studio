import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAddUserToOrganizationRole } from '@/features/organization/mutations/addUserToOrganizationRole';
import { useRemoveUserFromOrganizationRole } from '@/features/organization/mutations/removeUserFromOrganizationRole';
import { getOrganizationRolesQueryOptions } from '@/features/organization/queries/getOrganizationRoles';
import { SchemaOrganizationRole, SchemaUser } from '@/integrations/api/api.gen';
import { useQueryClient } from '@tanstack/react-query';
import { ChangeEvent, useState } from 'react';
import { toast } from 'sonner';

export function OrgUserRoleCheckbox({
	data,
	organizationId,
	readOnly,
	canRemove,
	orgRole,
	rolesReadAt,
	selectedRoles,
	setChangesMade,
}: {
	data: SchemaUser;
	organizationId: string;
	readOnly: boolean;
	canRemove: boolean;
	orgRole: SchemaOrganizationRole;
	/** When `selectedRoles` was read, in ms since the epoch. */
	rolesReadAt: number;
	selectedRoles: Record<string, SchemaOrganizationRole>;
	setChangesMade: (value: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const { mutate: addUser, isPending: isAddPending } = useAddUserToOrganizationRole();
	const { mutate: removeUser, isPending: isRemovePending } = useRemoveUserFromOrganizationRole();
	// A save doesn't read the list again, which would close the dialog of someone between two roles. So the box shows a
	// change made here until the list is next read, and goes back if it doesn't save.
	const [change, setChange] = useState({ checked: false, savedAt: 0 });
	const isChecked = change.savedAt >= rolesReadAt ? change.checked : !!selectedRoles[orgRole.id];

	const onChange = (event: ChangeEvent<HTMLInputElement>) => {
		const checked = event.target.checked;
		const save = {
			onSuccess: () => {
				// A read already on its way may have missed this change.
				void queryClient.cancelQueries({
					queryKey: getOrganizationRolesQueryOptions(organizationId).queryKey,
					exact: true,
				});
				setChange({ checked, savedAt: Date.now() });
				setChangesMade(true);
				toast.success(checked ? 'Role added successfully' : 'Role removed successfully');
			},
			onError: () => setChange(change),
		};
		setChange({ checked, savedAt: Infinity });
		if (checked) {
			addUser({ email: data.email, roleId: orgRole.id }, save);
		} else {
			removeUser({ userId: data.id, roleId: orgRole.id }, save);
		}
	};

	return (
		<Label key={orgRole.id} className="flex">
			<Input
				type="checkbox"
				className="w-6"
				disabled={readOnly || isAddPending || isRemovePending || (!canRemove && isChecked)}
				checked={isChecked}
				onChange={onChange}
			/>
			<span className="pl-4 pr-8 flex-1 py-2.5">{orgRole.roleName}</span>
		</Label>
	);
}
