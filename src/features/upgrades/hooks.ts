import { upgradeScheduleQueryOptions, upgradesOnAt } from '@/features/upgrades/queries';
import { hasStaffPermission } from '@/hooks/useAuth';
import { useNow } from '@/hooks/useNow';
import { memberIsOrganizationAdmin } from '@/hooks/usePermissions';
import type { User } from '@/integrations/api/api.patch';
import { useQuery } from '@tanstack/react-query';

/** Whether central manager answered the organization's schedule: every automatic-upgrade screen waits for this. */
export function useUpgradesAvailable(organizationId: string | undefined): boolean {
	const { data, dataUpdatedAt } = useQuery(upgradeScheduleQueryOptions(organizationId));
	return upgradesOnAt(data, dataUpdatedAt, useNow());
}

/**
 * Who central manager lets change an organization's notification settings (`requireOrganizationAdmin`): an admin of
 * it, or the core super user.
 */
export function canManageNotificationSettings(user: User | null, organizationId: string | undefined): boolean {
	if (!organizationId) { return false; }
	return user?.fabricRole === 'super_user' || memberIsOrganizationAdmin(user, organizationId);
}

/**
 * Who central manager lets move a cycle's dates and set the conservative hold. `/User/current` gives the core super
 * user every staff permission, so the staff check covers it.
 */
export function canManageUpgrades(user: User | null, organizationId: string | undefined): boolean {
	return (!!organizationId && memberIsOrganizationAdmin(user, organizationId))
		|| hasStaffPermission(user, 'upgradePolicy:manage');
}

/** Who central manager lets set or clear a stage link (`mayLinkClusters`). */
export function canSetStageLinks(user: User | null, organizationId: string | undefined): boolean {
	return (!!organizationId && memberIsOrganizationAdmin(user, organizationId))
		|| hasStaffPermission(user, 'cluster:update');
}
