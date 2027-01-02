import type { LocalUser } from '@/integrations/api/api.patch';

// Harper's own test (harper `security/superUserGuard.ts`), truthiness included.
function isActiveSuperUser(user: LocalUser): boolean {
	return Boolean(user.active && user.role?.permission?.super_user);
}

/**
 * Whether deactivating this user, or giving them a role without super_user, would leave the instance with
 * no active super user. Harper refuses both changes itself from v5.2.1 (`assertActiveSuperUserRemains` in
 * `alterUser`), but earlier versions, every 4.x included, apply them, so the form refuses them on every
 * version. It reads the last-polled user list, so two admins demoting the last two super users at once can
 * still get past it there.
 */
export function isOnlyActiveSuperUser(users: readonly LocalUser[], username: string): boolean {
	const target = users.find((user) => user.username === username);
	if (!target || !isActiveSuperUser(target)) {
		return false;
	}
	return !users.some((user) => user.username !== username && isActiveSuperUser(user));
}
