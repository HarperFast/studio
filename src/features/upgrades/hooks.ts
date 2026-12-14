import { upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import { hasStaffPermission, useCloudAuth } from '@/hooks/useAuth';
import type { User } from '@/integrations/api/api.patch';
import { useQuery } from '@tanstack/react-query';

/** Whether central manager answered the organization's schedule: every automatic-upgrade screen waits for this. */
export function useUpgradesAvailable(organizationId: string | undefined): boolean {
	const { data } = useQuery(upgradeScheduleQueryOptions(organizationId));
	return Boolean(data);
}

/** Central manager's organization admin: the `admin` role in it, or the core super user. */
export function isOrganizationAdmin(user: User | null | undefined, organizationId: string | undefined): boolean {
	if (!user || !organizationId) { return false; }
	if (user.fabricRole === 'super_user') { return true; }
	const role = user.roles?.[organizationId];
	return !!role && !('oauthProviders' in role) && role.role === 'admin';
}

/** Who central manager lets move a cycle's dates and set the conservative hold. */
export function canManageUpgrades(user: User | null | undefined, organizationId: string | undefined): boolean {
	return isOrganizationAdmin(user, organizationId) || hasStaffPermission(user ?? null, 'upgradePolicy:manage');
}

/** Who central manager lets set or clear a stage link (`mayLinkClusters`). */
export function canSetStageLinks(user: User | null | undefined, organizationId: string | undefined): boolean {
	return isOrganizationAdmin(user, organizationId) || hasStaffPermission(user ?? null, 'cluster:update');
}

export function useIsOrganizationAdmin(organizationId: string | undefined): boolean {
	const { user } = useCloudAuth();
	return isOrganizationAdmin(user, organizationId);
}
