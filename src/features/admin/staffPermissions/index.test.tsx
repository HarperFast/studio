/**
 * @vitest-environment jsdom
 */
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, del, toastError } = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	del: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, delete: del } }));
vi.mock('@/hooks/useAuth', () => ({
	useCloudAuth: () => ({
		user: { id: 'usr-me', email: 'me@harperdb.io', firstname: 'Mia', lastname: 'Admin' },
	}),
}));
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@/components/ui/select', () => import('@/features/admin/testing/nativeSelectMock'));

import { StaffPermissionsAdminPage } from './index';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

const GRANT = {
	id: 'usr-ops:upgrade:run',
	userId: 'usr-ops',
	permission: 'upgrade:run',
	role: 'fabric_staff',
	grantedBy: 'me@harperdb.io',
	grantedAt: '2026-12-01T12:00:00.000Z',
};

let listAnswer: () => Promise<unknown>;
let current: unknown[] = [];

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	for (const mock of [get, post, del, toastError]) { mock.mockReset(); }
	listAnswer = async () => ({ data: [GRANT] });
	current = [GRANT];
	get.mockImplementation((url: string) => {
		if (url === '/Admin/StaffPermissionGrant/') { return listAnswer(); }
		if (url === '/Admin/StaffPermissionGrant/?userId=usr-ops') { return Promise.resolve({ data: current }); }
		if (url === '/Admin/User/usr-ops') {
			return Promise.resolve({ data: { id: 'usr-ops', email: 'ops@harperdb.io', firstname: 'Oz', lastname: 'Ops' } });
		}
		if (url.startsWith('/Admin/User/?')) {
			return Promise.resolve({
				data: [{ id: 'usr-new', email: 'new@harperdb.io', firstname: 'Nia', lastname: 'New' }],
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

function renderPage() {
	render(
		<QueryClientProvider
			client={new QueryClient({
				queryCache: new QueryCache({ onError: queryErrorHandler }),
				mutationCache: new MutationCache({ onError: mutationErrorHandler }),
				defaultOptions: { queries: { retry: false } },
			})}
		>
			<StaffPermissionsAdminPage />
		</QueryClientProvider>,
	);
}

describe('StaffPermissionsAdminPage', () => {
	it('lists each grant with the account, what it allows and the role it applies in', async () => {
		renderPage();
		const row = await screen.findByRole('row', { name: GRANT.id });
		expect(await within(row).findByText('Oz Ops')).toBeTruthy();
		expect(within(row).getByText('upgrade:run')).toBeTruthy();
		expect(within(row).getByText(/Run upgrades outside the cycle/)).toBeTruthy();
		expect(within(row).getByText('fabric_staff')).toBeTruthy();
	});

	it('says so where central manager does not serve grants', async () => {
		listAnswer = () => Promise.reject(refusal(404, 'Not found'));
		renderPage();
		expect(await screen.findByText(/Staff permission grants aren't available on this Central Manager yet/))
			.toBeTruthy();
		expect(screen.queryByRole('button', { name: /Grant a permission/ })).toBeNull();
	});

	it('grants a permission to a staff account, and shows a refusal as sent', async () => {
		post.mockRejectedValue(refusal(409, "usr-new's role fabric_admin already holds upgradePolicy:manage"));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /Grant a permission/ }));
		const dialog = await screen.findByRole('dialog');
		const grant = within(dialog).getByRole('button', { name: 'Grant' }) as HTMLButtonElement;
		expect(grant.disabled).toBe(true);
		fireEvent.change(within(dialog).getByLabelText('Staff account'), { target: { value: 'ne' } });
		fireEvent.click(await within(dialog).findByRole('option', { name: /new@harperdb.io/ }));
		fireEvent.change(within(dialog).getByLabelText('Permission'), { target: { value: 'upgradePolicy:manage' } });
		expect(within(dialog).getByRole('option', { name: 'Change upgrade policy' })).toBeTruthy();
		await act(async () => {
			fireEvent.click(grant);
		});
		expect(post).toHaveBeenCalledWith('/Admin/StaffPermissionGrant/', {
			userId: 'usr-new',
			permission: 'upgradePolicy:manage',
		});
		expect(await within(dialog).findByText("usr-new's role fabric_admin already holds upgradePolicy:manage"))
			.toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('labels a permission the account already holds as granted, and sends nothing', async () => {
		get.mockImplementation((url: string) => {
			if (url === '/Admin/StaffPermissionGrant/') { return listAnswer(); }
			if (url === '/Admin/User/usr-ops') {
				return Promise.resolve({ data: { id: 'usr-ops', email: 'ops@harperdb.io', firstname: 'Oz', lastname: 'Ops' } });
			}
			if (url.startsWith('/Admin/User/?')) {
				return Promise.resolve({
					data: [{ id: 'usr-ops', email: 'ops@harperdb.io', firstname: 'Oz', lastname: 'Ops' }],
				});
			}
			return Promise.reject(new Error(`unexpected GET ${url}`));
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /Grant a permission/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Staff account'), { target: { value: 'op' } });
		fireEvent.click(await within(dialog).findByRole('option', { name: /ops@harperdb.io/ }));
		fireEvent.change(within(dialog).getByLabelText('Permission'), { target: { value: 'upgrade:run' } });
		const held = within(dialog).getByRole('button', { name: 'Already granted' }) as HTMLButtonElement;
		expect(held.disabled).toBe(true);
		expect(within(dialog).getByText(/already holds it, granted in the fabric_staff role/)).toBeTruthy();
		fireEvent.click(held);
		expect(post).not.toHaveBeenCalled();
		fireEvent.change(within(dialog).getByLabelText('Permission'), { target: { value: 'upgradePolicy:manage' } });
		expect((within(dialog).getByRole('button', { name: 'Grant' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('pages a long list of grants, newest first', async () => {
		listAnswer = async () => ({
			data: Array.from({ length: 30 }, (_, index) => ({
				...GRANT,
				id: `usr-${index}:upgrade:run`,
				userId: `usr-${index}`,
				grantedAt: `2026-11-${String(index + 1).padStart(2, '0')}T12:00:00.000Z`,
			})),
		});
		renderPage();
		const rows = (await screen.findAllByRole('row')).slice(1);
		expect(rows[0].getAttribute('aria-label')).toBe('usr-29:upgrade:run');
		expect(rows).toHaveLength(25);
		expect(screen.getByText('1–25 of 30')).toBeTruthy();
	});

	it('removes a grant, naming the account and the permission first', async () => {
		del.mockResolvedValue({ data: GRANT });
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: GRANT.id })).getByRole('button', {
				name: 'Remove upgrade:run from usr-ops',
			}),
		);
		const dialog = await screen.findByRole('alertdialog', { name: 'Remove Run upgrades outside the cycle?' });
		expect(await within(dialog).findByText('Oz Ops')).toBeTruthy();
		expect(within(dialog).queryByText(/usr-ops loses it/)).toBeNull();
		expect(within(dialog).getByRole('button', { name: 'Remove the permission' }).className).toMatch(/bg-red-600/);
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Remove the permission' }));
		});
		expect(del).toHaveBeenCalledWith('/Admin/StaffPermissionGrant/usr-ops%3Aupgrade%3Arun');
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});

	it('reports a removal answered with something else as an unknown outcome', async () => {
		del.mockResolvedValue({ data: {} });
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: GRANT.id })).getByRole('button', {
				name: 'Remove upgrade:run from usr-ops',
			}),
		);
		const dialog = await screen.findByRole('alertdialog');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Remove the permission' }));
		});
		expect(await within(dialog).findByText(/answered the grant change with something unexpected/)).toBeTruthy();
	});
	it('does not remove a grant given again since the dialog opened', async () => {
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: GRANT.id })).getByRole('button', {
				name: 'Remove upgrade:run from usr-ops',
			}),
		);
		const dialog = await screen.findByRole('alertdialog');
		current = [{ ...GRANT, role: 'fabric_support', grantedAt: '2026-12-14T09:00:00.000Z' }];
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Remove the permission' }));
		});
		expect(await within(dialog).findByText(/The grant changed since this dialog opened/)).toBeTruthy();
		expect(del).not.toHaveBeenCalled();
	});
});
