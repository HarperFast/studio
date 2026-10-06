/** @vitest-environment jsdom */
// jsdom: AdminShell imports useAuth, whose authStore touches localStorage at module load.
import { canSeeAdminSection, visibleAdminItems } from '@/features/admin/components/AdminShell';
import type { User } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';

const user = (fabricRole: User['fabricRole'], staffPermissions?: string[]) =>
	({ fabricRole, staffPermissions }) as User;

const labels = (u: User | null) => visibleAdminItems(u).map((item) => item.label);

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

	// super_user may password-login; without a Google SSO session the token mint
	// 403s, so the API Token page stays hidden even though it holds the permission.
	it('never shows the API Token page to super_user', () => {
		const withField = user('super_user', ['systemStatus:write', 'region:read', 'apiToken:create']);
		expect(labels(withField)).toEqual(['Notifications', 'Regions']);
		// Legacy API without staffPermissions: the fallback grants everything, so Grants shows too —
		// but the SSO carve-out still hides API Token.
		expect(labels(user('super_user'))).toEqual([
			'Notifications',
			'Regions',
			'Plans',
			'Grants',
			'Promo Codes',
			'Billing',
		]);
	});

	it('keeps the whole section for a legacy-API fabric_admin', () => {
		expect(labels(user('fabric_admin'))).toEqual([
			'Notifications',
			'Regions',
			'Plans',
			'Grants',
			'Promo Codes',
			'Billing',
			'API Token',
		]);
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

describe('admin rail order', () => {
	// Sorted so a new page has one obvious place; /admin's landing page is chosen in routes.ts, not by this order.
	it('lists the pages alphabetically by label', () => {
		const rail = visibleAdminItems(user('fabric_admin', [
			'agent:read',
			'apiToken:self',
			'cluster:read',
			'config:write',
			'host:read',
			'region:read',
			'systemStatus:write',
			'user:read',
			'user:status',
			'workflow:read',
		])).map((item) => item.label);
		expect(rail).toHaveLength(9);
		expect(rail).toEqual([...rail].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
	});
});
