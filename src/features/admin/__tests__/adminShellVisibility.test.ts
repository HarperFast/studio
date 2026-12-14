/** @vitest-environment jsdom */
// jsdom: AdminShell imports useAuth, whose authStore touches localStorage at module load.
import { adminRedirectFor, canSeeAdminSection, visibleAdminItems } from '@/features/admin/components/AdminShell';
import type { User } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';

const user = (fabricRole: User['fabricRole'], staffPermissions?: string[]) =>
	({ fabricRole, staffPermissions }) as User;

const labels = (u: User | null, upgradeRoutesServed = false) =>
	visibleAdminItems(u, upgradeRoutesServed).map((item) => item.label);

describe('admin section visibility', () => {
	it('shows every page to a holder of every page permission', () => {
		const admin = user('fabric_admin', [
			'systemStatus:write',
			'region:read',
			'host:read',
			'cluster:read',
			'config:write',
			'apiToken:create',
			'apiToken:self',
		]);
		expect(labels(admin)).toEqual(['API Tokens', 'Configuration', 'Hosts', 'Monitoring', 'Notifications', 'Regions']);
	});

	it('shows only the pages a narrower role holds', () => {
		expect(labels(user('fabric_support', ['systemStatus:write', 'region:read']))).toEqual([
			'Notifications',
			'Regions',
		]);
		expect(labels(user('fabric_readonly', ['region:read']))).toEqual(['Regions']);
		expect(labels(user('fabric_readonly', ['region:read', 'config:read']))).toEqual(['Regions']);
		expect(labels(user('fabric_readonly', ['region:read', 'host:read']))).toEqual(['Hosts', 'Regions']);
	});

	it('shows the API Tokens page to staff who can only manage their own tokens', () => {
		expect(labels(user('fabric_readonly', ['region:read', 'apiToken:self']))).toEqual(['API Tokens', 'Regions']);
	});

	it('hides the API Tokens page from an admin whose API sends only apiToken:create', () => {
		expect(labels(user('fabric_admin', ['apiToken:create']))).toEqual([]);
	});

	// Reading the policy is cluster:read, which every staff role holds; changing it is gated inside the page.
	it('shows Monitoring to every role that can read clusters', () => {
		expect(labels(user('fabric_readonly', ['cluster:read', 'region:read']))).toEqual(['Monitoring', 'Regions']);
		expect(labels(user('fabric_staff', ['cluster:read', 'monitoringPolicy:write']))).toEqual(['Monitoring']);
	});

	it('shows the Agent page only to staff holding agent:read', () => {
		expect(labels(user('fabric_readonly', ['agent:read']))).toEqual(['Agent']);
		expect(labels(user('fabric_staff', ['agent:run', 'config:write']))).toEqual(['Configuration']);
	});

	it('hides the Agent page from a central manager that predates staffPermissions', () => {
		expect(labels(user('fabric_admin'))).not.toContain('Agent');
	});

	it('hides the section entirely from customers', () => {
		expect(canSeeAdminSection(user('least_privileged', []))).toBe(false);
		expect(canSeeAdminSection(null)).toBe(false);
	});

	it('never shows the API Tokens page to super_user', () => {
		const withField = user('super_user', [
			'systemStatus:write',
			'region:read',
			'host:read',
			'apiToken:create',
			'apiToken:self',
		]);
		expect(labels(withField)).toEqual(['Hosts', 'Notifications', 'Regions']);
		// Legacy API without staffPermissions: the fallback grants everything, so the pricing pages show too —
		// but the SSO carve-out still hides API Tokens.
		expect(labels(user('super_user'))).toEqual([
			'Billing',
			'Configuration',
			'Grants',
			'Hosts',
			'Monitoring',
			'Notifications',
			'Plans',
			'Promo Codes',
			'Regions',
			'Users',
		]);
	});

	it('keeps the older pages, not API Tokens, for a legacy-API fabric_admin', () => {
		expect(labels(user('fabric_admin'))).toEqual([
			'Billing',
			'Configuration',
			'Grants',
			'Hosts',
			'Monitoring',
			'Notifications',
			'Plans',
			'Promo Codes',
			'Regions',
			'Users',
		]);
	});

	it('shows Users only to holders of user:status, not to every role that can read users', () => {
		expect(labels(user('fabric_admin', ['user:read', 'user:status', 'cluster:read']))).toEqual([
			'Monitoring',
			'Users',
		]);
		expect(labels(user('fabric_readonly', ['user:read', 'cluster:read']))).toEqual(['Monitoring']);
	});

	it('hides Users from a holder of user:status who cannot also read the users and clusters it shows', () => {
		expect(labels(user('fabric_admin', ['user:status', 'cluster:read']))).toEqual(['Monitoring']);
		expect(labels(user('fabric_admin', ['user:status', 'user:read']))).toEqual([]);
	});

	it('shows Workflows to holders of workflow:read', () => {
		expect(labels(user('fabric_readonly', ['workflow:read']))).toEqual(['Workflows']);
		expect(labels(user('fabric_support', ['cluster:read', 'workflow:read', 'workflow:manage']))).toEqual([
			'Monitoring',
			'Workflows',
		]);
	});

	it('hides Workflows from a legacy-API fabric_admin', () => {
		expect(labels(user('fabric_admin'))).not.toContain('Workflows');
	});
});

describe('automatic-upgrade pages', () => {
	const readonlyStaff = user('fabric_readonly', ['org:read', 'region:read', 'upgrade:read', 'user:read']);
	const admin = user('fabric_admin', [
		'org:read',
		'region:read',
		'staffGrant:manage',
		'systemStatus:write',
		'upgrade:read',
		'upgradePolicy:manage',
		'upgrade:run',
		'user:read',
	]);

	it('shows nothing new while central manager does not serve the routes, whatever the permissions', () => {
		expect(labels(readonlyStaff)).toEqual(['Billing', 'Regions']);
		expect(labels(admin)).toEqual(['Billing', 'Notifications', 'Regions']);
	});

	it('shows each page to the accounts holding its permissions once the routes answer', () => {
		expect(labels(readonlyStaff, true)).toEqual(['Billing', 'Organizations', 'Regions', 'Upgrades']);
		expect(labels(admin, true)).toEqual([
			'Billing',
			'Notifications',
			'Organizations',
			'Regions',
			'Staff Permissions',
			'Upgrades',
		]);
	});

	it('hides them from an account without the permissions, served or not', () => {
		expect(labels(user('fabric_readonly', ['region:read', 'org:read']), true)).toEqual(['Billing', 'Regions']);
		// Organizations also lists organizations, which needs org:read.
		expect(labels(user('fabric_readonly', ['region:read', 'upgrade:read']), true)).toEqual(['Regions', 'Upgrades']);
		// Staff Permissions picks the account from the user table.
		expect(labels(user('fabric_admin', ['staffGrant:manage']), true)).toEqual([]);
	});

	it('never shows them on a central manager that predates staffPermissions', () => {
		expect(labels(user('fabric_admin'), true)).not.toContain('Upgrades');
		expect(labels(user('super_user'), true)).not.toContain('Staff Permissions');
	});

	it('reads permissions from the list alone, so a granted one counts without a role change', () => {
		expect(labels(user('fabric_staff', ['upgrade:read', 'staffGrant:manage', 'user:read']), true)).toEqual([
			'Staff Permissions',
			'Upgrades',
		]);
	});

	it('keeps a permitted page open before central manager has answered, and never redirects onto one', () => {
		expect(adminRedirectFor(readonlyStaff, '/admin/upgrades')).toBeNull();
		expect(adminRedirectFor(readonlyStaff, '/admin/upgrades/releases')).toBeNull();
		expect(adminRedirectFor(readonlyStaff, '/admin/staff-permissions')).toBe('/admin/billing');
		expect(adminRedirectFor(user('fabric_readonly', ['upgrade:read']), '/admin/notifications')).toBe('/');
		expect(adminRedirectFor(user('fabric_readonly', ['upgrade:read']), '/admin/upgrades')).toBeNull();
	});
});

describe('admin rail order', () => {
	// Sorted so a new page has one obvious place; /admin's landing page is chosen in routes.ts, not by this order.
	it('lists the pages alphabetically by label', () => {
		const rail = visibleAdminItems(
			user('fabric_admin', [
				'agent:read',
				'apiToken:self',
				'cluster:read',
				'config:write',
				'host:read',
				'org:read',
				'region:read',
				'staffGrant:manage',
				'systemStatus:write',
				'upgrade:read',
				'user:read',
				'user:status',
				'workflow:read',
			]),
			true,
		).map((item) => item.label);
		expect(rail).toHaveLength(13);
		expect(rail).toEqual([...rail].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
	});
});
