/**
 * @vitest-environment jsdom
 */
import { EmailPreferences } from '@/features/notifications/components/EmailPreferences';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { USER } = vi.hoisted(() => ({
	USER: {
		id: 'usr-1',
		fabricRole: 'least_privileged',
		roles: {
			'org-a': { organizationName: 'Acme', role: 'member' },
			'org-b': { organizationName: 'Beta', role: 'admin' },
		},
	},
}));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => ({ user: USER, isLoading: false }),
}));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({}) }));

let stored: boolean | null = null;

function renderPreferences() {
	return render(
		<QueryClientProvider client={queryClient}>
			<EmailPreferences />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	stored = null;
	queryClient.clear();
	centralManager.reset();
	centralManager.on('get', '/UpgradeSchedule/', ({ params }) =>
		params.organizationId === 'org-a'
			? { organizationId: 'org-a', track: 'standard', upcoming: [] }
			: refuse(404));
	centralManager.on(
		'get',
		'/NotificationPreference/org-a',
		() => ({ organizationId: 'org-a', email: stored, emailEnabled: stored === true }),
	);
});
afterEach(() => cleanup());

describe('EmailPreferences', () => {
	it("sets the member's own email choice for an organization whose upgrades are on", async () => {
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationPreference/org-a', ({ body }) => {
			bodies.push(body);
			stored = (body as { email: boolean }).email;
			// An answer that disagrees with what is stored: the switch must end on the read-back, not on this.
			return { organizationId: 'org-a', email: !stored, emailEnabled: !stored };
		});
		renderPreferences();

		const toggle = await screen.findByRole('switch', { name: "Email me Acme's notices" });
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		fireEvent.click(toggle);

		await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
		expect(bodies).toEqual([{ email: true }]);
		// The switch ends on what central manager reads back, not on the save's own answer.
		const put = centralManager.requests.findIndex((request) => request.method === 'put');
		await waitFor(() =>
			expect(
				centralManager.requests.slice(put).some((request) =>
					request.method === 'get' && request.path === '/NotificationPreference/org-a'
				),
			).toBe(true)
		);
		expect(screen.queryByRole('switch', { name: "Email me Beta's notices" })).toBeNull();
		expect(centralManager.requests.some((request) => request.path === '/NotificationPreference/org-b')).toBe(false);
	});

	it("shows nothing while no organization's automatic upgrades are on", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		const view = renderPreferences();

		await waitFor(() =>
			expect(centralManager.requests.filter((request) => request.path === '/UpgradeSchedule/')).toHaveLength(2)
		);
		expect(view.container.innerHTML).toBe('');
	});
});
