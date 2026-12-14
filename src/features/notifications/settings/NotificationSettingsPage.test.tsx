/**
 * @vitest-environment jsdom
 */
import { NotificationSettingsPage } from '@/features/notifications/settings/NotificationSettingsPage';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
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
vi.mock('@/features/organization/components/OrgPageLayout', () => ({
	OrgPageLayout: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));

const asRole = (role: string) => ({
	user: { id: 'usr-1', fabricRole: 'least_privileged', roles: { 'org-a': { organizationName: 'Acme', role } } },
	isLoading: false,
});
const stored: {
	organizationId: string;
	emails: string[];
	webhookUrl: string | null;
	webhookSecretSet: boolean;
	updatedAt: string | null;
} = {
	organizationId: 'org-a',
	emails: ['ops@example.com'],
	webhookUrl: null,
	webhookSecretSet: false,
	updatedAt: null,
};

function renderPage() {
	return render(
		<QueryClientProvider client={queryClient}>
			<NotificationSettingsPage />
		</QueryClientProvider>,
	);
}

const settingsReads = () =>
	centralManager.requests.filter((request) => request.path.startsWith('/NotificationSettings/'));

beforeEach(() => {
	queryClient.clear();
	centralManager.reset();
	auth.value = asRole('admin');
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
	centralManager.on('get', '/NotificationSettings/org-a', () => stored);
});
afterEach(() => cleanup());

describe('NotificationSettingsPage', () => {
	it('saves the whole form and shows a new signing secret once, outside the cache', async () => {
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return {
				...stored,
				emails: ['ops@example.com', 'oncall@example.com'],
				webhookUrl: 'https://hooks.example.com/harper',
				webhookSecretSet: true,
				webhookSecret: 'whsec_c2VjcmV0',
				updatedAt: '2026-12-14T15:00:00.000Z',
			};
		});
		renderPage();

		expect(await screen.findByText('ops@example.com')).toBeTruthy();
		fireEvent.change(screen.getByLabelText('Email address to add'), { target: { value: 'oncall@example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Add' }));
		fireEvent.change(screen.getByLabelText('Webhook URL'), { target: { value: 'https://hooks.example.com/harper' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText('whsec_c2VjcmV0')).toBeTruthy();
		expect(bodies).toEqual([{
			emails: ['ops@example.com', 'oncall@example.com'],
			webhookUrl: 'https://hooks.example.com/harper',
		}]);
		const cached = [
			...queryClient.getQueryCache().getAll().map((query) => query.state.data),
			...queryClient.getMutationCache().getAll().map((mutation) => mutation.state.data),
		];
		expect(JSON.stringify(cached)).not.toContain('whsec_');
		expect(await screen.findByRole('checkbox', { name: /Replace the signing secret/ })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(screen.queryByText('whsec_c2VjcmV0')).toBeNull();
	});

	it('asks for a new secret only when told to, and with a webhook', async () => {
		centralManager.on('get', '/NotificationSettings/org-a', () => ({
			...stored,
			webhookUrl: 'https://hooks.example.com/harper',
			webhookSecretSet: true,
		}));
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return {
				...stored,
				webhookUrl: 'https://hooks.example.com/harper',
				webhookSecretSet: true,
				updatedAt: '2026-12-14T16:00:00.000Z',
			};
		});
		renderPage();

		fireEvent.click(await screen.findByRole('checkbox', { name: /Replace the signing secret/ }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await screen.findByText('Saved.');
		expect(bodies).toEqual([{
			emails: ['ops@example.com'],
			webhookUrl: 'https://hooks.example.com/harper',
			rotateWebhookSecret: true,
		}]);
	});

	it('follows the stored settings until edited, then says when they changed elsewhere', async () => {
		let current = stored;
		centralManager.on('get', '/NotificationSettings/org-a', () => current);
		renderPage();

		expect(await screen.findByText('ops@example.com')).toBeTruthy();
		current = { ...stored, emails: ['ops@example.com', 'sre@example.com'], updatedAt: '2026-12-14T16:00:00.000Z' };
		await queryClient.refetchQueries({ queryKey: ['notification-settings', 'org-a'] });
		expect(await screen.findByText('sre@example.com')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Remove ops@example.com' }));
		current = { ...current, webhookUrl: 'https://hooks.example.com/other', updatedAt: '2026-12-14T17:00:00.000Z' };
		await queryClient.refetchQueries({ queryKey: ['notification-settings', 'org-a'] });

		expect(await screen.findByText('These settings changed since you opened them')).toBeTruthy();
		expect(screen.queryByText('ops@example.com')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Load the latest' }));
		expect(screen.getByText('ops@example.com')).toBeTruthy();
		expect((screen.getByLabelText('Webhook URL') as HTMLInputElement).value).toBe('https://hooks.example.com/other');
	});

	it("keeps another admin's change to a field this admin left alone", async () => {
		let current = stored;
		const bodies: unknown[] = [];
		centralManager.on('get', '/NotificationSettings/org-a', () => current);
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return { ...current, ...(body as object), updatedAt: '2026-12-14T18:00:00.000Z' };
		});
		renderPage();

		fireEvent.change(await screen.findByLabelText('Webhook URL'), { target: { value: 'https://hooks.example.com/a' } });
		current = { ...stored, emails: ['ops@example.com', 'sre@example.com'], updatedAt: '2026-12-14T17:00:00.000Z' };
		await queryClient.refetchQueries({ queryKey: ['notification-settings', 'org-a'] });
		await screen.findByText('These settings changed since you opened them');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await screen.findByText('Saved.');
		expect(bodies).toEqual([{
			emails: ['ops@example.com', 'sre@example.com'],
			webhookUrl: 'https://hooks.example.com/a',
		}]);
	});

	it("shows central manager's refusal as it words it", async () => {
		centralManager.on(
			'put',
			'/NotificationSettings/org-a',
			() => refuse(400, 'The webhook URL must resolve only to public addresses'),
		);
		renderPage();

		fireEvent.change(await screen.findByLabelText('Webhook URL'), { target: { value: 'https://10.0.0.1/hook' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText('The webhook URL must resolve only to public addresses')).toBeTruthy();
		expect(screen.getByText("The settings weren't saved")).toBeTruthy();
	});

	it('refuses a webhook URL that is not https before sending it', async () => {
		renderPage();

		fireEvent.change(await screen.findByLabelText('Webhook URL'), { target: { value: 'http://hooks.example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(screen.getByRole('alert').textContent).toContain('https://');
		expect(centralManager.requests.some((request) => request.method === 'put')).toBe(false);
	});

	it('tells a member who is not an admin, and reads nothing', async () => {
		auth.value = asRole('member');
		renderPage();

		expect(await screen.findByText('Only organization admins can change notification settings.')).toBeTruthy();
		expect(settingsReads()).toHaveLength(0);
	});

	it("says the page isn't available while the schedule answers 404, and reads nothing", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Notification settings aren't available for this organization.")).toBeTruthy();
		expect(settingsReads()).toHaveLength(0);
	});
});
