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
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn(), dismiss: vi.fn() } }));

import { BlackoutsAdminPage } from './index';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

const FREEZE = {
	id: 'ubl-1',
	startsAt: '2099-12-20T00:00:00.000Z',
	endsAt: '2100-01-05T00:00:00.000Z',
	reason: 'Winter freeze',
	createdBy: 'sky@harperdb.io',
	endedAt: null,
};
const PAST = {
	...FREEZE,
	id: 'ubl-0',
	startsAt: '2020-01-01T00:00:00.000Z',
	endsAt: '2020-01-02T00:00:00.000Z',
	reason: 'Old',
};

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
	current = { 'ubl-1': FREEZE, 'ubl-0': PAST };
	get.mockImplementation((url: string) => {
		if (url === '/Admin/UpgradeBlackout/') { return Promise.resolve({ data: [PAST, FREEZE] }); }
		const one = url.match(/^\/Admin\/UpgradeBlackout\/(.+)$/);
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
			<BlackoutsAdminPage />
		</QueryClientProvider>,
	);
}

describe('BlackoutsAdminPage', () => {
	it('lists each blackout in UTC with its status, and offers no change without upgradePolicy:manage', async () => {
		renderPage();
		const freeze = await screen.findByRole('row', { name: 'Winter freeze' });
		expect(within(freeze).getByText('2099-12-20 00:00 UTC')).toBeTruthy();
		expect(within(freeze).getByText('upcoming')).toBeTruthy();
		expect(within(screen.getByRole('row', { name: 'Old' })).getByText('over')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /New blackout/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'End' })).toBeNull();
	});

	it('enters a blackout, read as UTC, and shows a refused range as sent', async () => {
		granted.add('upgradePolicy:manage');
		post.mockRejectedValue(refusal(400, 'A blackout may last at most 400 days'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /New blackout/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Starts (UTC)'), { target: { value: '2027-12-20T00:00' } });
		fireEvent.change(within(dialog).getByLabelText('Ends (UTC)'), { target: { value: '2029-01-05T00:00' } });
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: ' Long freeze ' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Enter blackout' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/UpgradeBlackout/', {
			startsAt: '2027-12-20T00:00:00.000Z',
			endsAt: '2029-01-05T00:00:00.000Z',
			reason: 'Long freeze',
		});
		expect(await within(dialog).findByText('A blackout may last at most 400 days')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('refuses an end before the start without sending', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /New blackout/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Starts (UTC)'), { target: { value: '2027-12-20T00:00' } });
		fireEvent.change(within(dialog).getByLabelText('Ends (UTC)'), { target: { value: '2027-12-19T00:00' } });
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'x' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Enter blackout' }));
		expect(await within(dialog).findByText('The end must be after the start.')).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('changes only the end, after checking nobody changed it meanwhile', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...FREEZE, endsAt: '2100-01-10T00:00:00.000Z' } });
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: 'Winter freeze' })).getByRole('button', { name: 'Change' }),
		);
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Ends (UTC)'), { target: { value: '2100-01-10T00:00' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(get).toHaveBeenCalledWith('/Admin/UpgradeBlackout/ubl-1');
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeBlackout/ubl-1', { endsAt: '2100-01-10T00:00:00.000Z' });
	});

	it('refuses a change to a blackout someone ended since the dialog opened', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: 'Winter freeze' })).getByRole('button', { name: 'Change' }),
		);
		const dialog = await screen.findByRole('dialog');
		current['ubl-1'] = { ...FREEZE, endedAt: '2026-12-14T00:00:00.000Z' };
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'Winter freeze, extended' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(await within(dialog).findByText(/changed since this dialog opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('ends a blackout now', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...FREEZE, endedAt: '2026-12-14T00:00:00.000Z' } });
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: 'Winter freeze' })).getByRole('button', { name: 'End' }),
		);
		const dialog = await screen.findByRole('alertdialog');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'End now' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeBlackout/ubl-1', { end: true });
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});
});
