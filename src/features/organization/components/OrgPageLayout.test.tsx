/**
 * @vitest-environment jsdom
 */
import { OrgPageLayout } from '@/features/organization/components/OrgPageLayout';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth } = vi.hoisted(() => ({ auth: { value: { user: null as unknown, isLoading: false } } }));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => auth.value,
}));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-a' }) }));
vi.mock('@/components/SectionRail', () => ({
	SectionRail: ({ items }: { items: { label: string; to: string; children?: { label: string; to: string }[] }[] }) => (
		<pre data-testid="rail">{JSON.stringify(items.map(({ label, to, children }) => ({ label, to, children })))}</pre>
	),
}));

const admin = {
	user: {
		id: 'usr-1',
		fabricRole: 'least_privileged',
		roles: {
			'org-a': {
				organizationName: 'Acme',
				role: 'admin',
				permission: { super_user: true },
				organization: { update: true, delete: true },
			},
		},
	},
	isLoading: false,
};

const rail = () => JSON.parse(screen.getByTestId('rail').textContent ?? '[]');

function renderLayout() {
	return render(
		<QueryClientProvider client={queryClient}>
			<OrgPageLayout>
				<p>page</p>
			</OrgPageLayout>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	queryClient.clear();
	centralManager.reset();
	auth.value = admin;
});
afterEach(() => cleanup());

describe('OrgPageLayout', () => {
	it('keeps Settings exactly as before while the schedule answers 404', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderLayout();

		await waitFor(() => expect(centralManager.requests).toHaveLength(1));
		expect(rail().find((item: { label: string }) => item.label === 'Settings')).toEqual({
			label: 'Settings',
			to: '/org-a/settings',
		});
	});

	it("gives an admin's Settings a Notifications page while upgrades are on", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
		renderLayout();

		await waitFor(() =>
			expect(rail().find((item: { label: string }) => item.label === 'Settings').children).toEqual([
				{ label: 'Authentication', to: '/org-a/settings', exact: true },
				{ label: 'Notifications', to: '/org-a/settings/notifications' },
			])
		);
	});
});
