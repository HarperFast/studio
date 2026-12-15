import { SubNavItem, SubNavRail } from '@/components/SubNavRail';
import { upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { hasStaffPermission, useCloudAuth } from '@/hooks/useAuth';
import { LocalUser, StaffPermission, User } from '@/integrations/api/api.patch';
import { errorStatus } from '@/lib/errorStatus';
import { useQuery } from '@tanstack/react-query';
import { Outlet, useLocation } from '@tanstack/react-router';
import {
	BellIcon,
	BotIcon,
	Building2Icon,
	CircleArrowUpIcon,
	CreditCardIcon,
	GlobeIcon,
	KeyRoundIcon,
	LayersIcon,
	ReceiptTextIcon,
	ServerIcon,
	ShieldCheckIcon,
	SirenIcon,
	SlidersHorizontalIcon,
	TicketIcon,
	UsersIcon,
	WorkflowIcon,
} from 'lucide-react';

/**
 * Shell for the Admin section: a responsive sub-nav rail (so future admin
 * endpoints slot in as new items) plus the active page. Each item names the
 * staff permissions its page needs, plus any account carve-out; the rail shows
 * only the pages the account holds, and holding any of them grants entry. The
 * dashboard route guard already handles the unauthenticated redirect.
 */
// Sorted by label; a test keeps it so. /admin lands on Notifications (adminIndexRoute) whatever the order, and
// anyone not permitted on a page is bounced to their first visible one here.
const items: Array<
	SubNavItem & {
		permission: StaffPermission;
		alsoNeeds?: StaffPermission[];
		ssoAccountOnly?: boolean;
		needsPermissionsField?: boolean;
		needsUpgradeRoutes?: boolean;
	}
> = [
	// A central manager that predates staffPermissions predates the agent endpoints too.
	{ to: '/admin/agent', label: 'Agent', icon: BotIcon, permission: 'agent:read', needsPermissionsField: true },
	// Only an API that sends apiToken:self has the token endpoints this page drives (DESIGN.md);
	// super_user cannot mint a staff credential.
	{
		to: '/admin/api-token',
		label: 'API Tokens',
		icon: KeyRoundIcon,
		permission: 'apiToken:self',
		ssoAccountOnly: true,
		needsPermissionsField: true,
	},
	// Reads the fleet through the org collection, so org:read is the gate that actually matters.
	{ to: '/admin/billing', label: 'Billing', icon: CreditCardIcon, permission: 'org:read' },
	// Gated on write, not read: every staff role can read Configuration, but the page is for editing it.
	{ to: '/admin/configuration', label: 'Configuration', icon: SlidersHorizontalIcon, permission: 'config:write' },
	{ to: '/admin/grants', label: 'Grants', icon: ReceiptTextIcon, permission: 'grant:read' },
	{ to: '/admin/hosts', label: 'Hosts', icon: ServerIcon, permission: 'host:read' },
	{ to: '/admin/monitoring', label: 'Monitoring', icon: SirenIcon, permission: 'cluster:read' },
	{ to: '/admin/notifications', label: 'Notifications', icon: BellIcon, permission: 'systemStatus:write' },
	// Lists organizations through the admin organization search, which needs org:read.
	{
		to: '/admin/organizations',
		label: 'Organizations',
		icon: Building2Icon,
		permission: 'upgrade:read',
		alsoNeeds: ['org:read'],
		needsPermissionsField: true,
		needsUpgradeRoutes: true,
	},
	{ to: '/admin/plans', label: 'Plans', icon: LayersIcon, permission: 'plan:read' },
	// Credit codes need billing:read and voucher codes grant:read; every staff role holding one holds both.
	{ to: '/admin/promo-codes', label: 'Promo Codes', icon: TicketIcon, permission: 'grant:read' },
	{ to: '/admin/regions', label: 'Regions', icon: GlobeIcon, permission: 'region:read' },
	// Picking the account to grant reads the user table.
	{
		to: '/admin/staff-permissions',
		label: 'Staff Permissions',
		icon: ShieldCheckIcon,
		permission: 'staffGrant:manage',
		alsoNeeds: ['user:read'],
		needsPermissionsField: true,
		needsUpgradeRoutes: true,
	},
	{
		to: '/admin/upgrades',
		label: 'Upgrades',
		icon: CircleArrowUpIcon,
		permission: 'upgrade:read',
		needsPermissionsField: true,
		needsUpgradeRoutes: true,
		children: [
			{ to: '/admin/upgrades', label: 'Overview', exact: true },
			{ to: '/admin/upgrades/releases', label: 'Releases' },
			{ to: '/admin/upgrades/blackouts', label: 'Blackouts' },
			{ to: '/admin/upgrades/exceptions', label: 'Exceptions' },
		],
	},
	// Gated on deactivation's permission, which keeps the page fabric_admin-only; the details lookup needs both reads.
	{
		to: '/admin/users',
		label: 'Users',
		icon: UsersIcon,
		permission: 'user:status',
		alsoNeeds: ['user:read', 'cluster:read'],
	},
	// A central manager that predates staffPermissions predates the workflow endpoints too.
	{
		to: '/admin/workflows',
		label: 'Workflows',
		icon: WorkflowIcon,
		permission: 'workflow:read',
		needsPermissionsField: true,
	},
];

function permittedAdminItems(user: User | LocalUser | null) {
	const isSuperUser = user !== null && 'fabricRole' in user && user.fabricRole === 'super_user';
	const hasPermissionsField = user !== null && 'staffPermissions' in user && user.staffPermissions !== undefined;
	return items.filter((item) =>
		hasStaffPermission(user, item.permission)
		&& (item.alsoNeeds ?? []).every((permission) => hasStaffPermission(user, permission))
		&& !(item.ssoAccountOnly && isSuperUser)
		&& !(item.needsPermissionsField && !hasPermissionsField)
	);
}

export function visibleAdminItems(user: User | LocalUser | null, upgradeRoutesServed = false) {
	return permittedAdminItems(user).filter((item) => upgradeRoutesServed || !item.needsUpgradeRoutes);
}

/** Whether the account may enter /admin at all — drives the Navbar link too. */
export function canSeeAdminSection(user: User | LocalUser | null): boolean {
	return permittedAdminItems(user).some((item) => !item.needsUpgradeRoutes);
}

// Decided from permissions alone, since it runs before any request: a permitted page stays, whether or not central
// manager serves it (the page says so), and a redirect lands only on a page that needs no route check.
export function adminRedirectFor(user: User | LocalUser | null, pathname: string): string | null {
	const current = items.find((item) => pathname.startsWith(item.to));
	if (current && permittedAdminItems(user).includes(current)) { return null; }
	const landing = visibleAdminItems(user);
	if (!landing.length) { return '/'; }
	return current ? landing[0].to : null;
}

/**
 * Asked only for an account that could see an upgrade page. A failed refresh hides them again, unless
 * `keepThroughFailedRefresh`: the rail keeps the last answer through a failure that is not a refusal, since the page
 * under it still shows its data. A 404 answers `null` and hides them either way.
 */
export function useUpgradeRoutesServed(
	user: User | LocalUser | null,
	{ keepThroughFailedRefresh = false }: { keepThroughFailedRefresh?: boolean } = {},
): boolean {
	const asks = permittedAdminItems(user).some((item) => item.needsUpgradeRoutes);
	const { data, isError, error } = useQuery({ ...upgradeSettingsQueryOptions(), enabled: asks });
	if (!asks || data == null) { return false; }
	if (!isError) { return true; }
	const status = errorStatus(error);
	return keepThroughFailedRefresh && status !== 401 && status !== 403;
}

export function AdminShell() {
	const { isLoading, user } = useCloudAuth();
	const { pathname } = useLocation();
	const upgradeRoutesServed = useUpgradeRoutesServed(user, { keepThroughFailedRefresh: true });

	if (isLoading || adminRedirectFor(user, pathname)) { return null; }
	const visible = visibleAdminItems(user, upgradeRoutesServed);

	return (
		<div className="mt-32 px-4 pt-4 md:px-12 min-h-[calc(100vh-(--spacing(32))-var(--notification-banner-height))]">
			<div className="md:grid gap-6 md:grid-cols-12">
				<aside className="md:col-span-3 lg:col-span-2 mb-4 md:mb-0">
					{visible.length > 0 && <SubNavRail items={visible} ariaLabel="Admin sections" />}
				</aside>
				<section className="md:col-span-9 lg:col-span-10 min-w-0">
					<Outlet />
				</section>
			</div>
		</div>
	);
}
