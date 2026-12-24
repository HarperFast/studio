import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAddUserToOrganizationRole } from '@/features/organization/mutations/addUserToOrganizationRole';
import { useRemoveUserFromOrganizationRole } from '@/features/organization/mutations/removeUserFromOrganizationRole';
import { getOrganizationRolesQueryOptions } from '@/features/organization/queries/getOrganizationRoles';
import { SchemaOrganizationRole, SchemaUser } from '@/integrations/api/api.gen';
import { useQueryClient } from '@tanstack/react-query';
import { ChangeEvent, useEffect, useRef, useState } from 'react';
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
	rolesReadAt: number;
	selectedRoles: Record<string, SchemaOrganizationRole>;
	setChangesMade: (value: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const { mutateAsync: addUser, isPending: isAddPending } = useAddUserToOrganizationRole();
	const { mutateAsync: removeUser, isPending: isRemovePending } = useRemoveUserFromOrganizationRole();
	// Shown until the list is next read. A save doesn't read it, which would close the dialog of someone between two roles.
	const [change, setChange] = useState({ checked: false, savedAt: 0 });
	const isChecked = change.savedAt >= rolesReadAt ? change.checked : !!selectedRoles[orgRole.id];

	const isMounted = useRef(false);
	useEffect(() => {
		isMounted.current = true;
		return () => {
			isMounted.current = false;
		};
	}, []);

	const onChange = async (event: ChangeEvent<HTMLInputElement>) => {
		const checked = event.target.checked;
		setChange({ checked, savedAt: Infinity });
		try {
			await (checked
				? addUser({ email: data.email, roleId: orgRole.id })
				: removeUser({ userId: data.id, roleId: orgRole.id }));
		} catch {
			setChange(change);
			return;
		}
		// Drop a list already on its way, which may have missed this change. With the dialog closed, ask for a new one.
		const list = { queryKey: getOrganizationRolesQueryOptions(organizationId).queryKey, exact: true };
		void (isMounted.current ? queryClient.cancelQueries(list) : queryClient.invalidateQueries(list));
		setChange({ checked, savedAt: Date.now() });
		setChangesMade(true);
		toast.success(checked ? 'Role added successfully' : 'Role removed successfully');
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
