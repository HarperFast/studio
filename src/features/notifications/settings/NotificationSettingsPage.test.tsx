/**
 * @vitest-environment jsdom
 */
import { NotificationSettingsPage } from '@/features/notifications/settings/NotificationSettingsPage';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-a' }),
	Link: ({ children, to }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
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
		fireEvent.change(screen.getByLabelText('Add an email address'), { target: { value: 'oncall@example.com' } });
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

		// Shown once, so it comes into view and takes focus, and closing it uncopied asks first.
		expect(document.activeElement?.textContent).toContain('whsec_c2VjcmV0');
		fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'Close without copying the secret?' });
		expect(screen.getByText('whsec_c2VjcmV0')).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Close it' }));
		await waitFor(() => expect(screen.queryByText('whsec_c2VjcmV0')).toBeNull());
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
		const dialog = await screen.findByRole('alertdialog', { name: 'Replace the signing secret?' });
		expect(dialog.textContent).toContain('https://hooks.example.com/harper');
		expect(dialog.textContent).toContain('stop verifying');
		expect(bodies).toEqual([]);
		fireEvent.click(within(dialog).getByRole('button', { name: 'Replace the secret and save' }));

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
		fireEvent.click(screen.getByRole('button', { name: 'Discard edits and load the latest' }));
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

	it('asks about an address typed but not added before saving, instead of dropping it', async () => {
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return { ...stored, ...(body as object), updatedAt: '2026-12-14T18:00:00.000Z' };
		});
		renderPage();

		fireEvent.change(await screen.findByLabelText('Add an email address'), { target: { value: 'sre@example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText("sre@example.com isn't added yet")).toBeTruthy();
		expect(bodies).toEqual([]);
		fireEvent.click(screen.getByRole('button', { name: 'Add it and save' }));

		await screen.findByText('Saved.');
		expect(bodies).toEqual([{ emails: ['ops@example.com', 'sre@example.com'], webhookUrl: null }]);
	});

	it('saves without a typed address when told to', async () => {
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return { ...stored, updatedAt: '2026-12-14T18:00:00.000Z' };
		});
		renderPage();

		fireEvent.change(await screen.findByLabelText('Add an email address'), { target: { value: 'sre@example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Save without it' }));

		await screen.findByText('Saved.');
		expect(bodies).toEqual([{ emails: ['ops@example.com'], webhookUrl: null }]);
		expect((screen.getByLabelText('Add an email address') as HTMLInputElement).value).toBe('');
	});

	it('takes "Saved." away on the next edit, and says why an address was not added', async () => {
		centralManager.on(
			'put',
			'/NotificationSettings/org-a',
			() => ({ ...stored, updatedAt: '2026-12-14T18:00:00.000Z' }),
		);
		renderPage();

		fireEvent.change(await screen.findByLabelText('Webhook URL'), { target: { value: 'https://hooks.example.com/a' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await screen.findByText('Saved.');
		fireEvent.change(screen.getByLabelText('Add an email address'), { target: { value: 'OPS@example.com' } });
		expect(screen.queryByText('Saved.')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Add' }));
		expect(screen.getByRole('alert').textContent).toBe('OPS@example.com is already in the list.');
		expect(screen.getByText('1 of 10 addresses.')).toBeTruthy();
	});

	it('asks before removing the webhook, naming it and saying the secret goes with it', async () => {
		centralManager.on('get', '/NotificationSettings/org-a', () => ({
			...stored,
			webhookUrl: 'https://hooks.example.com/harper',
			webhookSecretSet: true,
		}));
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return { ...stored, updatedAt: '2026-12-14T18:00:00.000Z' };
		});
		renderPage();

		fireEvent.change(await screen.findByDisplayValue('https://hooks.example.com/harper'), { target: { value: '' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		const dialog = await screen.findByRole('alertdialog', { name: 'Remove the webhook?' });
		expect(dialog.textContent).toContain('https://hooks.example.com/harper');
		expect(dialog.textContent).toContain('deletes its signing secret');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(bodies).toEqual([]);

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Remove the webhook and save' }));
		await screen.findByText('Saved.');
		expect(bodies).toEqual([{ emails: ['ops@example.com'], webhookUrl: null }]);
	});

	it('keeps the form when a refresh fails, and says the settings may be out of date', async () => {
		queryClient.setQueryDefaults(['notification-settings'], { retry: false });
		renderPage();
		expect(await screen.findByText('ops@example.com')).toBeTruthy();

		centralManager.on('get', '/NotificationSettings/org-a', () => refuse(502));
		await act(() => queryClient.refetchQueries({ queryKey: ['notification-settings', 'org-a'] }));

		expect(await screen.findByText(/Couldn't refresh the notification settings/)).toBeTruthy();
		expect(screen.getByText('ops@example.com')).toBeTruthy();
	});

	it('sends nothing when the webhook it was asked to remove changed since the page read it', async () => {
		let current = { ...stored, webhookUrl: 'https://hooks.example.com/a', webhookSecretSet: true };
		const bodies: unknown[] = [];
		centralManager.on('get', '/NotificationSettings/org-a', () => current);
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return { ...stored, updatedAt: '2026-12-14T18:00:00.000Z' };
		});
		renderPage();

		fireEvent.change(await screen.findByDisplayValue('https://hooks.example.com/a'), { target: { value: '' } });
		current = { ...current, webhookUrl: 'https://hooks.example.com/b', updatedAt: '2026-12-14T17:00:00.000Z' };
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Remove the webhook and save' }));

		expect(await screen.findByText(/The webhook URL changed since you opened this page, so nothing was saved/))
			.toBeTruthy();
		expect(bodies).toEqual([]);
	});

	it("sends nothing when the latest settings can't be read just before saving", async () => {
		queryClient.setQueryDefaults(['notification-settings'], { retry: false });
		const bodies: unknown[] = [];
		centralManager.on('put', '/NotificationSettings/org-a', ({ body }) => {
			bodies.push(body);
			return stored;
		});
		renderPage();

		fireEvent.change(await screen.findByLabelText('Webhook URL'), { target: { value: 'https://hooks.example.com/a' } });
		centralManager.on('get', '/NotificationSettings/org-a', () => refuse(502));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText(/The latest settings couldn't be read, so nothing was saved/)).toBeTruthy();
		expect(bodies).toEqual([]);
	});
});
