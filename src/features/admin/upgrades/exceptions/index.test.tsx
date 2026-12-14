/**
 * @vitest-environment jsdom
 */
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, patch, post, toastError } = vi.hoisted(() => ({
	get: vi.fn(),
	patch: vi.fn(),
	post: vi.fn(),
	toastError: vi.fn(),
}));
let granted = new Set<string>();

vi.mock('@/config/apiClient', () => ({ apiClient: { get, patch, post } }));
vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: (permission: string) => granted.has(permission) }));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: <T,>(value: T) => value }));
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@/components/ui/select', () => import('@/features/admin/testing/nativeSelectMock'));
vi.mock('@tanstack/react-router', () => import('@/features/admin/testing/routerMock'));

import { routerSearch } from '@/features/admin/testing/routerMock';
import { ExceptionsAdminPage } from './index';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

const OVERDUE = {
	id: 'uex-1',
	organizationId: 'org-1',
	clusterId: null,
	kind: 'exclude',
	version: null,
	reason: 'Customer freeze during audit',
	approvedBy: 'cto@example.com',
	reviewDueAt: '2026-11-01T00:00:00.000Z',
	overdue: true,
	endedAt: null,
};
const STAY = {
	...OVERDUE,
	id: 'uex-2',
	clusterId: 'clu-9',
	kind: 'stay',
	version: '5.3.4',
	reason: 'Pinned for a plugin',
	reviewDueAt: '2099-01-10T00:00:00.000Z',
	overdue: false,
};
const ENDED = { ...OVERDUE, id: 'uex-3', reason: 'Old exception', overdue: false, endedAt: '2026-10-01T00:00:00.000Z' };

let current: Record<string, unknown>;
let listed: unknown[];

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	granted = new Set(['upgrade:read']);
	for (const mock of [get, patch, post, toastError]) { mock.mockReset(); }
	current = { 'uex-1': OVERDUE, 'uex-2': STAY, 'uex-3': ENDED };
	listed = [OVERDUE, STAY, ENDED];
	routerSearch.current = {};
	get.mockImplementation((url: string) => {
		if (url === '/Admin/UpgradeException/') { return Promise.resolve({ data: listed }); }
		if (url === '/Admin/UpgradeSettings/') {
			return Promise.resolve({ data: { mode: 'all', settings: { exceptionReviewDays: 30 } } });
		}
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
		const one = url.match(/^\/Admin\/UpgradeException\/(.+)$/);
		if (one && current[one[1]]) { return Promise.resolve({ data: current[one[1]] }); }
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
			<ExceptionsAdminPage />
		</QueryClientProvider>,
	);
}

describe('ExceptionsAdminPage', () => {
	it('lists the exceptions in force in one table, soonest review first, and the ended ones behind a filter', async () => {
		renderPage();
		const rows = await screen.findAllByRole('row');
		expect(rows.map((row) => row.getAttribute('aria-label')).slice(1)).toEqual(['uex-1', 'uex-2']);
		const overdue = screen.getByRole('row', { name: 'uex-1' });
		expect(within(overdue).getByText('Past review date')).toBeTruthy();
		const stay = screen.getByRole('row', { name: 'uex-2' });
		expect(within(stay).getByText('Stay at or below 5.3.4 (5.x only)')).toBeTruthy();
		expect(within(stay).getByText('clu-9')).toBeTruthy();
		expect(screen.queryByText('Old exception')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Ended (1)' }));
		expect(await screen.findByText('Old exception')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Past their review date (1)' }));
		expect(screen.getAllByRole('row')).toHaveLength(2);
		expect(screen.getByRole('row', { name: 'uex-1' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull();
	});

	it('opens on the filter or the one exception a link names', async () => {
		routerSearch.current = { show: 'overdue' };
		renderPage();
		expect(await screen.findByRole('row', { name: 'uex-1' })).toBeTruthy();
		expect(screen.queryByRole('row', { name: 'uex-2' })).toBeNull();
		cleanup();
		routerSearch.current = { exception: 'uex-3' };
		renderPage();
		expect(await screen.findByRole('row', { name: 'uex-3' })).toBeTruthy();
		expect(screen.getAllByRole('row')).toHaveLength(2);
		fireEvent.click(screen.getByRole('button', { name: 'Show all exceptions' }));
		expect(await screen.findByRole('row', { name: 'uex-1' })).toBeTruthy();
	});

	it('names the organization and cluster an exception covers, where the account may read organizations', async () => {
		granted.add('org:read');
		get.mockImplementation((url: string) => {
			if (url === '/Admin/UpgradeException/') { return Promise.resolve({ data: listed }); }
			if (url.startsWith('/Admin/Organization/?id=org-1&')) {
				return Promise.resolve({
					data: [{ id: 'org-1', name: 'Acme Corp', clusters: [{ id: 'clu-9', name: 'billing-db' }] }],
				});
			}
			return Promise.reject(new Error(`unexpected GET ${url}`));
		});
		renderPage();
		const stay = await screen.findByRole('row', { name: 'uex-2' });
		expect(await within(stay).findByRole('link', { name: 'Acme Corp' })).toBeTruthy();
		expect(within(stay).getByText('billing-db')).toBeTruthy();
		expect(within(stay).getByText('org-1')).toBeTruthy();
		expect(within(stay).getByText('clu-9')).toBeTruthy();
	});

	it('pages a long list of exceptions', async () => {
		listed = Array.from({ length: 30 }, (_, index) => ({
			...STAY,
			id: `uex-p${index}`,
			reviewDueAt: `2099-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
		}));
		renderPage();
		expect(await screen.findByRole('row', { name: 'uex-p0' })).toBeTruthy();
		expect(screen.getByText('1–25 of 30')).toBeTruthy();
		expect(screen.queryByRole('row', { name: 'uex-p29' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		expect(await screen.findByRole('row', { name: 'uex-p29' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Ended (0)' }));
		fireEvent.click(screen.getByRole('button', { name: 'In force (30)' }));
		expect(await screen.findByRole('row', { name: 'uex-p0' })).toBeTruthy();
		expect(screen.getByText('1–25 of 30')).toBeTruthy();
	});

	it('follows a link to another exception while the page is open', async () => {
		routerSearch.current = { exception: 'uex-3' };
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const view = render(
			<QueryClientProvider client={queryClient}>
				<ExceptionsAdminPage />
			</QueryClientProvider>,
		);
		expect(await screen.findByRole('row', { name: 'uex-3' })).toBeTruthy();
		routerSearch.current = { exception: 'uex-2' };
		view.rerender(
			<QueryClientProvider client={queryClient}>
				<ExceptionsAdminPage />
			</QueryClientProvider>,
		);
		expect(await screen.findByRole('row', { name: 'uex-2' })).toBeTruthy();
		expect(screen.queryByRole('row', { name: 'uex-3' })).toBeNull();
	});

	it('confirms an overdue exception', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({
			data: {
				...OVERDUE,
				overdue: false,
				reviewDueAt: '2027-01-13T00:00:00.000Z',
				confirmedAt: '2026-12-14T00:00:00Z',
			},
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Confirm exception uex-1' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText('Customer freeze during audit')).toBeTruthy();
		expect(within(dialog).getByText('Exclude from automatic upgrades')).toBeTruthy();
		expect(await within(dialog).findByText(/due for review again on \d{4}-\d{2}-\d{2}/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
		});
		expect(get).toHaveBeenCalledWith('/Admin/UpgradeException/uex-1');
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeException/uex-1', { confirm: true });
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});

	it('ends an exception, and shows a refusal as sent', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockRejectedValue(refusal(409, 'The exception has ended'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'End exception uex-2' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText('Stay at or below 5.3.4 (5.x only)')).toBeTruthy();
		expect(within(dialog).getByText('clu-9')).toBeTruthy();
		const end = within(dialog).getByRole('button', { name: 'End the exception' });
		expect(end.className).toMatch(/bg-red-600/);
		await act(async () => {
			fireEvent.click(end);
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeException/uex-2', { end: true });
		expect(await within(dialog).findByText('The exception has ended')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('changes a stay exception’s version after a fresh read', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...STAY, version: '5.3.5' } });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Change exception uex-2' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByText('clu-9')).toBeTruthy();
		expect((within(dialog).getByRole('button', { name: 'No changes to save' }) as HTMLButtonElement).disabled).toBe(
			true,
		);
		fireEvent.change(within(dialog).getByLabelText('Version'), { target: { value: '5.3.5' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(get).toHaveBeenCalledWith('/Admin/UpgradeException/uex-2');
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeException/uex-2', { version: '5.3.5' });
	});

	it('sets an exclude exception for a whole organization', async () => {
		granted.add('upgradePolicy:manage');
		post.mockResolvedValue({ data: { ...OVERDUE, id: 'uex-9', organizationId: 'org-7' } });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /New exception/ }));
		const dialog = await screen.findByRole('dialog');
		const picker = within(dialog).getByLabelText('Organization');
		fireEvent.focus(picker);
		fireEvent.click(await within(dialog).findByRole('option', { name: /Seven/ }));
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Migration in progress' } });
		fireEvent.change(within(dialog).getByLabelText('Approved by'), { target: { value: 'vp@example.com' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set exception' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/UpgradeException/', {
			organizationId: 'org-7',
			kind: 'exclude',
			reason: 'Migration in progress',
			approvedBy: 'vp@example.com',
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('sets a stay exception for one cluster picked by search, and shows a refused version as sent', async () => {
		granted.add('upgradePolicy:manage');
		post.mockRejectedValue(refusal(400, '"version" must be a semver version'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /New exception/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.click(within(dialog).getByRole('radio', { name: 'One cluster' }));
		fireEvent.change(within(dialog).getByLabelText('Cluster'), { target: { value: 'prod' } });
		fireEvent.click(await within(dialog).findByRole('button', { name: /prod-api/ }));
		fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'stay' } });
		fireEvent.change(within(dialog).getByLabelText('Version'), { target: { value: '5.3' } });
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Plugin' } });
		fireEvent.change(within(dialog).getByLabelText('Approved by'), { target: { value: 'vp@example.com' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set exception' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/UpgradeException/', {
			organizationId: 'org-4',
			clusterId: 'clu-4',
			kind: 'stay',
			version: '5.3',
			reason: 'Plugin',
			approvedBy: 'vp@example.com',
		});
		expect(await within(dialog).findByText('"version" must be a semver version')).toBeTruthy();
	});
	it('refuses to confirm an exception someone changed since the dialog opened', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Confirm exception uex-1' }));
		const dialog = await screen.findByRole('alertdialog');
		current['uex-1'] = { ...OVERDUE, approvedBy: 'someone-else@example.com' };
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
		});
		expect(await within(dialog).findByText(/changed since this dialog opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});
});
