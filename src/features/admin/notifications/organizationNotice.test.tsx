/**
 * @vitest-environment jsdom
 */
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, toastError, toastSuccess } = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));
let served = true;
let granted = new Set<string>();

vi.mock('@/config/apiClient', () => ({ apiClient: { get, post } }));
vi.mock('@/features/admin/components/AdminShell', () => ({ useUpgradeRoutesServed: () => served }));
vi.mock('@/hooks/useAuth', () => ({
	useCloudAuth: () => ({ user: null }),
	hasStaffPermission: (_user: unknown, permission: string) => granted.has(permission),
	useStaffPermission: (permission: string) => granted.has(permission),
}));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: <T,>(value: T) => value }));
vi.mock('@/features/notifications/hooks', () => ({
	useNotifications: () => ({
		data: [{ id: 'sys-1', type: 'info', message: 'Global notice', startAt: null, endAt: null }],
		isLoading: false,
	}),
}));
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess, dismiss: vi.fn() } }));
vi.mock('@/components/ui/select', () => import('@/features/admin/testing/nativeSelectMock'));

import { NotificationsAdminIndex } from './index';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	served = true;
	granted = new Set(['systemStatus:write', 'org:read', 'cluster:read']);
	for (const mock of [get, post, toastError, toastSuccess]) { mock.mockReset(); }
	get.mockImplementation((url: string) => {
		if (url.startsWith('/Admin/Organization/?')) { return Promise.resolve({ data: [{ id: 'org-7', name: 'Seven' }] }); }
		if (url.startsWith('/Admin/ClusterMonitoringPolicy/?search=')) {
			return Promise.resolve({
				data: [{
					clusterId: 'clu-4',
					clusterName: 'prod-api',
					organizationId: 'org-4',
					organizationName: 'Four',
					monitoringPolicy: 'page',
				}],
			});
		}
		return Promise.reject(new Error(`unexpected GET ${url}`));
	});
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

async function openDialog() {
	render(
		<QueryClientProvider
			client={new QueryClient({ mutationCache: new MutationCache({ onError: mutationErrorHandler }) })}
		>
			<NotificationsAdminIndex />
		</QueryClientProvider>,
	);
	fireEvent.click(screen.getByRole('button', { name: 'New notification' }));
	return screen.findByRole('dialog');
}

async function fillOrganizationNotice(dialog: HTMLElement) {
	fireEvent.change(within(dialog).getByLabelText('Audience'), { target: { value: 'organization' } });
	fireEvent.focus(within(dialog).getByLabelText('Organization'));
	fireEvent.click(await within(dialog).findByRole('option', { name: /Seven/ }));
	fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: ' Planned maintenance ' } });
	fireEvent.change(within(dialog).getByLabelText('Message'), {
		target: { value: 'Your clusters restart on Tuesday.' },
	});
	fireEvent.change(within(dialog).getByLabelText('Shown in Studio until (local time)'), {
		target: { value: '2099-01-01T00:00' },
	});
}

describe('the notice form’s audience', () => {
	it('is not offered where central manager does not serve the routes, so the form is as it was', async () => {
		served = false;
		const dialog = await openDialog();
		expect(within(dialog).queryByLabelText('Audience')).toBeNull();
		expect(within(dialog).getByRole('button', { name: 'Create' })).toBeTruthy();
	});

	it('is not offered to staff who cannot search organizations', async () => {
		granted.delete('org:read');
		const dialog = await openDialog();
		expect(within(dialog).queryByLabelText('Audience')).toBeNull();
	});

	it('offers no cluster to staff who cannot search clusters', async () => {
		granted.delete('cluster:read');
		const dialog = await openDialog();
		fireEvent.change(within(dialog).getByLabelText('Audience'), { target: { value: 'organization' } });
		expect(within(dialog).getByLabelText('Organization')).toBeTruthy();
		expect(within(dialog).queryByRole('radio', { name: 'About one of its clusters' })).toBeNull();
	});

	it('is not offered when editing a notice everyone sees', async () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<NotificationsAdminIndex />
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).queryByLabelText('Audience')).toBeNull();
	});

	it('posts a notice to one organization’s members, on the channels chosen', async () => {
		post.mockResolvedValue({ data: { id: 'ntf-1', organizationId: 'org-7' } });
		const dialog = await openDialog();
		await fillOrganizationNotice(dialog);
		fireEvent.click(within(dialog).getByLabelText('Email'));
		expect(await within(dialog).findByText('Seven', { selector: 'strong' })).toBeTruthy();
		expect(within(dialog).getByText(/Goes to every member of/).textContent).toMatch(/and by email now\.$/);
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/OrganizationNotification/', {
			action: 'create',
			sourceId: expect.stringMatching(/^studio-[0-9a-f]{32}$/),
			organizationId: 'org-7',
			type: 'info',
			title: 'Planned maintenance',
			message: 'Your clusters restart on Tuesday.',
			endAt: new Date('2099-01-01T00:00').toISOString(),
			channels: ['studio', 'email'],
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(toastSuccess).toHaveBeenCalledWith('Notice posted', {
			description: 'The organization’s members see it in Studio now.',
		});
	});

	it('names a cluster picked by search as the notice’s subject', async () => {
		post.mockResolvedValue({ data: { id: 'ntf-2', organizationId: 'org-4' } });
		const dialog = await openDialog();
		fireEvent.change(within(dialog).getByLabelText('Audience'), { target: { value: 'organization' } });
		fireEvent.click(within(dialog).getByRole('radio', { name: 'About one of its clusters' }));
		fireEvent.change(within(dialog).getByLabelText('Cluster'), { target: { value: 'prod' } });
		fireEvent.click(await within(dialog).findByRole('button', { name: /prod-api/ }));
		fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Restart' } });
		fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: 'It restarts.' } });
		fireEvent.change(within(dialog).getByLabelText('Shown in Studio until (local time)'), {
			target: { value: '2099-01-01T00:00' },
		});
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
		});
		expect(post).toHaveBeenCalledWith(
			'/Admin/OrganizationNotification/',
			expect.objectContaining({ organizationId: 'org-4', clusterId: 'clu-4' }),
		);
	});

	it('needs an end time and an https link, and sends nothing without them', async () => {
		const dialog = await openDialog();
		await fillOrganizationNotice(dialog);
		fireEvent.change(within(dialog).getByLabelText('Shown in Studio until (local time)'), { target: { value: '' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
		expect(await within(dialog).findByText(/Give an end time/)).toBeTruthy();
		fireEvent.change(within(dialog).getByLabelText('Shown in Studio until (local time)'), {
			target: { value: '2099-01-01T00:00' },
		});
		fireEvent.change(within(dialog).getByLabelText('Link (optional)'), { target: { value: 'http://status' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
		expect(await within(dialog).findByText('The link must be an https:// address.')).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('needs an end in the future when no start is given, since the notice starts when posted', async () => {
		const dialog = await openDialog();
		await fillOrganizationNotice(dialog);
		fireEvent.change(within(dialog).getByLabelText('Shown in Studio until (local time)'), {
			target: { value: '2001-01-01T00:00' },
		});
		fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
		expect(await within(dialog).findByText('End time must be in the future.')).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('keeps the organization form, with posting off, when the routes stop answering mid-draft', async () => {
		const { rerender } = render(
			<QueryClientProvider client={new QueryClient()}>
				<NotificationsAdminIndex />
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'New notification' }));
		const dialog = await screen.findByRole('dialog');
		await fillOrganizationNotice(dialog);
		served = false;
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<NotificationsAdminIndex />
			</QueryClientProvider>,
		);
		expect(within(dialog).getByText(/Organization notices can't be posted right now/)).toBeTruthy();
		expect((within(dialog).getByRole('button', { name: 'Post notice' }) as HTMLButtonElement).disabled).toBe(true);
		expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe(' Planned maintenance ');
		expect(within(dialog).queryByRole('button', { name: 'Create' })).toBeNull();
	});

	it('locks the audience while a notice is posting', async () => {
		post.mockReturnValue(new Promise(() => undefined));
		const dialog = await openDialog();
		await fillOrganizationNotice(dialog);
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
		});
		await within(dialog).findByRole('button', { name: 'Posting…' });
		expect((within(dialog).getByLabelText('Audience') as HTMLSelectElement).disabled).toBe(true);
	});

	it('sends the same draft again under the same sourceId, and an edited one under a new one', async () => {
		post.mockRejectedValue(refusal(404, 'Organization not found'));
		const dialog = await openDialog();
		await fillOrganizationNotice(dialog);
		const send = async () => {
			const button = await within(dialog).findByRole('button', { name: 'Post notice' });
			await act(async () => {
				fireEvent.click(button);
			});
			await within(dialog).findByText('Organization not found');
		};
		await send();
		await send();
		fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Planned maintenance, moved' } });
		await send();
		const ids = post.mock.calls.map(([, body]) => (body as { sourceId: string }).sourceId);
		expect(ids).toHaveLength(3);
		expect(ids[1]).toBe(ids[0]);
		expect(ids[2]).not.toBe(ids[0]);
		expect(toastError).not.toHaveBeenCalled();
	});

	it('gives the same draft a new sourceId once the account signs in again', async () => {
		post.mockRejectedValue(new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED'));
		const dialog = await openDialog();
		await fillOrganizationNotice(dialog);
		const send = async () => {
			await act(async () => {
				fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
			});
			await within(dialog).findByText(/timeout/);
		};
		await send();
		vi.spyOn(authStore, 'getSignInRevision').mockReturnValue(authStore.getSignInRevision(OverallAppSignIn) + 1);
		await send();
		const ids = post.mock.calls.map(([, body]) => (body as { sourceId: string }).sourceId);
		expect(ids).toHaveLength(2);
		expect(ids[1]).not.toBe(ids[0]);
	});

	it('keeps a draft’s sourceId across a reopened dialog until it is posted', async () => {
		post.mockRejectedValueOnce(new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED'));
		post.mockResolvedValue({ data: { id: 'ntf-1', organizationId: 'org-7' } });
		const postFrom = async (dialog: HTMLElement) => {
			await fillOrganizationNotice(dialog);
			await act(async () => {
				fireEvent.click(within(dialog).getByRole('button', { name: 'Post notice' }));
			});
		};
		const first = await openDialog();
		await postFrom(first);
		await within(first).findByText(/timeout/);
		fireEvent.click(within(first).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		fireEvent.click(screen.getByRole('button', { name: 'New notification' }));
		await postFrom(await screen.findByRole('dialog'));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		fireEvent.click(screen.getByRole('button', { name: 'New notification' }));
		await postFrom(await screen.findByRole('dialog'));
		const ids = post.mock.calls.map(([, body]) => (body as { sourceId: string }).sourceId);
		expect(ids).toHaveLength(3);
		expect(ids[1]).toBe(ids[0]);
		expect(ids[2]).not.toBe(ids[0]);
	});
});
