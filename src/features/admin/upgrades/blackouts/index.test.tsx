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
vi.mock('@tanstack/react-router', () => import('@/features/admin/testing/routerMock'));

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
	current = { 'ubl-1': FREEZE, 'ubl-0': PAST };
	listed = [PAST, FREEZE];
	get.mockImplementation((url: string) => {
		if (url === '/Admin/UpgradeBlackout/') { return Promise.resolve({ data: listed }); }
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
		expect(within(freeze).getByText('Upcoming')).toBeTruthy();
		expect(screen.queryByRole('row', { name: 'Old' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Over or ended (1)' }));
		expect(within(await screen.findByRole('row', { name: 'Old' })).getByText('Over')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /New blackout/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /^End/ })).toBeNull();
	});

	it('shows what is in force and ahead first, pages the history behind a filter, and offers no change on it', async () => {
		granted.add('upgradePolicy:manage');
		listed = [
			FREEZE,
			...Array.from({ length: 30 }, (_, index) => ({
				...PAST,
				id: `ubl-old-${index}`,
				startsAt: `2020-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
				endsAt: `2020-01-${String(index + 1).padStart(2, '0')}T12:00:00.000Z`,
				reason: `Old freeze ${index}, a long reason that keeps going so the column has to wrap at word boundaries`,
			})),
		];
		renderPage();
		expect(await screen.findByRole('row', { name: 'Winter freeze' })).toBeTruthy();
		expect(screen.getAllByRole('row')).toHaveLength(2);
		fireEvent.click(screen.getByRole('button', { name: 'Over or ended (30)' }));
		expect(await screen.findByRole('row', { name: /Old freeze 29,/ })).toBeTruthy();
		expect(screen.getByText('1–25 of 30')).toBeTruthy();
		expect(screen.queryByRole('row', { name: /Old freeze 0,/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Change the blackout/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /^End the blackout/ })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		expect(await screen.findByRole('row', { name: /Old freeze 0,/ })).toBeTruthy();
	});

	it('enters a blackout, read as UTC, and shows a refused range as sent', async () => {
		granted.add('upgradePolicy:manage');
		post.mockRejectedValue(refusal(400, 'A blackout may last at most 400 days'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /New blackout/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Starts (UTC)'), { target: { value: '2027-12-20T00:00' } });
		fireEvent.change(within(dialog).getByLabelText('Ends (UTC)'), { target: { value: '2029-01-05T00:00' } });
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: ' Long freeze ' } });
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
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'x' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Enter blackout' }));
		expect(await within(dialog).findByText('The end must be after the start.')).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('changes only the end, after checking nobody changed it meanwhile', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...FREEZE, endsAt: '2100-01-10T00:00:00.000Z' } });
		renderPage();
		fireEvent.click(
			within(await screen.findByRole('row', { name: 'Winter freeze' })).getByRole('button', {
				name: /^Change the blackout/,
			}),
		);
		const dialog = await screen.findByRole('dialog');
		expect((within(dialog).getByRole('button', { name: 'No changes to save' }) as HTMLButtonElement).disabled).toBe(
			true,
		);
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
			within(await screen.findByRole('row', { name: 'Winter freeze' })).getByRole('button', {
				name: /^Change the blackout/,
			}),
		);
		const dialog = await screen.findByRole('dialog');
		current['ubl-1'] = { ...FREEZE, endedAt: '2026-12-14T00:00:00.000Z' };
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Winter freeze, extended' } });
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
			within(await screen.findByRole('row', { name: 'Winter freeze' })).getByRole('button', {
				name: 'End the blackout 2099-12-20 00:00 UTC to 2100-01-05 00:00 UTC',
			}),
		);
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText(/Winter freeze/)).toBeTruthy();
		expect(within(dialog).getByText('2099-12-20 00:00 UTC')).toBeTruthy();
		const end = within(dialog).getByRole('button', { name: 'End the blackout' });
		expect(end.className).toMatch(/bg-red-600/);
		expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
		await act(async () => {
			fireEvent.click(end);
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeBlackout/ubl-1', { end: true });
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});
});
