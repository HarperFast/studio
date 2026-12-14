/**
 * @vitest-environment jsdom
 */
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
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
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to, params }: { children: ReactNode; to: string; params?: Record<string, string> }) => (
		<a href={to.replace('$organizationId', params?.organizationId ?? '')}>{children}</a>
	),
}));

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
	reviewDueAt: '2027-01-10T00:00:00.000Z',
	overdue: false,
};
const ENDED = { ...OVERDUE, id: 'uex-3', reason: 'Old exception', overdue: false, endedAt: '2026-10-01T00:00:00.000Z' };

let current: Record<string, unknown>;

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
	get.mockImplementation((url: string) => {
		if (url === '/Admin/UpgradeException/') { return Promise.resolve({ data: [OVERDUE, STAY, ENDED] }); }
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
	it('shows the exceptions past their review date first, and hides ended ones until asked', async () => {
		renderPage();
		const overdue = await screen.findByRole('region', { name: /Past their review date/ });
		expect(within(overdue).getByText('Customer freeze during audit')).toBeTruthy();
		expect(within(overdue).getByText('past review date')).toBeTruthy();
		expect(within(overdue).queryByText('Pinned for a plugin')).toBeNull();
		const all = screen.getByRole('region', { name: /All exceptions/ });
		expect(within(all).getByText('stay at or below 5.3.4 (within 5.x)')).toBeTruthy();
		expect(within(all).getByText('cluster clu-9')).toBeTruthy();
		expect(within(all).queryByText('Old exception')).toBeNull();
		fireEvent.click(within(all).getByRole('switch'));
		expect(within(all).getByText('Old exception')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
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
		const overdue = await screen.findByRole('region', { name: /Past their review date/ });
		fireEvent.click(within(overdue).getByRole('button', { name: 'Confirm' }));
		const dialog = await screen.findByRole('alertdialog');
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
		const all = await screen.findByRole('region', { name: /All exceptions/ });
		fireEvent.click(within(within(all).getByRole('row', { name: 'uex-2' })).getByRole('button', { name: 'End' }));
		const dialog = await screen.findByRole('alertdialog');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'End' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeException/uex-2', { end: true });
		expect(await within(dialog).findByText('The exception has ended')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('changes a stay exception’s version after a fresh read', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...STAY, version: '5.3.5' } });
		renderPage();
		const all = await screen.findByRole('region', { name: /All exceptions/ });
		fireEvent.click(within(within(all).getByRole('row', { name: 'uex-2' })).getByRole('button', { name: 'Change' }));
		const dialog = await screen.findByRole('dialog');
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
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'Migration in progress' } });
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
		fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'stay' } });
		fireEvent.change(within(dialog).getByLabelText('Version'), { target: { value: '5.3' } });
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'Plugin' } });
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
		const overdue = await screen.findByRole('region', { name: /Past their review date/ });
		fireEvent.click(within(overdue).getByRole('button', { name: 'Confirm' }));
		const dialog = await screen.findByRole('alertdialog');
		current['uex-1'] = { ...OVERDUE, approvedBy: 'someone-else@example.com' };
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
		});
		expect(await within(dialog).findByText(/changed since this dialog opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});
});
