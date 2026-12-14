/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, patch, toastError } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), toastError: vi.fn() }));
let granted = new Set<string>();

vi.mock('@/config/apiClient', () => ({ apiClient: { get, patch } }));
vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: (permission: string) => granted.has(permission) }));
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@/components/ui/select', () => import('@/features/admin/testing/nativeSelectMock'));

import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache } from '@tanstack/react-query';
import { UpgradesOverview } from './index';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

const SETTINGS = {
	mode: 'dry-run',
	modeSetBy: null,
	modeSetAt: null,
	refusedMode: null,
	settings: { windowStartHourUtc: 15, freeTierNotices: false, upgradeChecks: 'automatic' },
	invalidSettings: null,
};

const PLAN = {
	mode: 'dry-run',
	refusedMode: null,
	month: '2026-12',
	cycles: [{
		id: 'org-1:2026-12',
		organizationId: 'org-1',
		status: 'planned',
		dryRun: true,
		noticeAt: '2026-12-01T15:00:00.000Z',
		stageAt: '2026-12-08T15:00:00.000Z',
		productionAt: '2026-12-10T15:00:00.000Z',
		pins: { '5': '5.4.2' },
		upgrades: [
			{
				clusterId: 'clu-stage',
				organizationId: 'org-1',
				role: 'stage',
				fromVersion: '5.4.0',
				toVersion: '5.4.2',
				status: 'due',
				scheduledAt: '2026-12-08T15:00:00.000Z',
				waitReason: 'outside the window',
			},
			{
				clusterId: 'clu-held',
				organizationId: 'org-1',
				role: 'production',
				status: 'skipped',
				skipReason: 'exception exc-1 excludes it',
			},
		],
	}],
	spread: [{ week: 2, weekday: 2, startHourUtc: 15, organizations: 3 }],
	builds: { '5.4.2': 1 },
	skipped: [{
		cycleId: 'org-1:2026-12',
		organizationId: 'org-1',
		clusterId: 'clu-held',
		status: 'skipped',
		code: 'exception',
		reason: 'exception exc-1 excludes it',
	}],
	overdueExceptions: [],
};

const STATUS = {
	mode: 'dry-run',
	months: ['2026-12', '2026-11'],
	behind: [{ clusterId: 'clu-old', organizationId: 'org-2', kind: 'paid', version: '5.1.0', minimum: '5.2.0' }],
	skipped: [],
	failed: [],
	stuck: [],
	toPatch: [],
	waiting: [],
	interrupted: [],
	deadDeliveries: [{ id: 'd-1', notificationId: 'ntf-1', organizationId: 'org-2', channel: 'email', lastError: '550' }],
	overdueExceptions: [],
	paused: [],
	autoPausedLines: {},
};

let statusAnswer: () => Promise<unknown>;
let settingsAnswer: () => Promise<unknown>;
let planAnswer: (url: string) => Promise<unknown>;

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	granted = new Set(['upgrade:read']);
	get.mockReset();
	patch.mockReset();
	toastError.mockReset();
	settingsAnswer = async () => ({ data: SETTINGS });
	statusAnswer = async () => ({ data: STATUS });
	// Echoes the month asked for, as central manager does.
	planAnswer = async (url) => ({ data: { ...PLAN, month: new URL(url, 'http://cm').searchParams.get('month') } });
	get.mockImplementation((url: string) => {
		if (url === '/Admin/UpgradeSettings/') { return settingsAnswer(); }
		if (url.startsWith('/Admin/Upgrade/plan')) { return planAnswer(url); }
		if (url === '/Admin/Upgrade/status') { return statusAnswer(); }
		return Promise.reject(new Error(`unexpected GET ${url}`));
	});
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function renderPage() {
	// The app's own error routing, so a test can tell an inline refusal from a toast.
	const queryClient = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<UpgradesOverview />
		</QueryClientProvider>,
	);
	return queryClient;
}

describe('UpgradesOverview', () => {
	it('says so, and shows nothing else, where central manager does not serve the routes', async () => {
		settingsAnswer = () => Promise.reject(refusal(404, 'Not found'));
		renderPage();
		expect(await screen.findByText(/does not serve automatic upgrades yet/)).toBeTruthy();
		expect(screen.queryByText('Mode')).toBeNull();
		expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/Admin/Upgrade/'), expect.anything());
		expect(toastError).not.toHaveBeenCalled();
	});

	it('shows the mode, settings, what is due, everything skipped and the status report', async () => {
		renderPage();
		expect(await screen.findByText('Every cycle is planned and reported. Nothing is sent and nothing is started.'))
			.toBeTruthy();
		expect(screen.getByText('windowStartHourUtc')).toBeTruthy();

		const due = await screen.findByRole('region', { name: /^Due/ });
		expect(within(due).getByText('clu-stage')).toBeTruthy();
		expect(within(due).getByText('outside the window')).toBeTruthy();
		expect(within(due).getByText('2026-12-08 15:00 UTC')).toBeTruthy();

		const skipped = screen.getByRole('region', { name: /^Skipped \(/ });
		expect(within(skipped).getByText('clu-held')).toBeTruthy();
		expect(within(skipped).getByText('exception exc-1 excludes it')).toBeTruthy();

		const behind = await screen.findByRole('region', { name: /^Behind/ });
		expect(within(behind).getByText('clu-old')).toBeTruthy();
		expect(within(behind).getByText('5.2.0')).toBeTruthy();
		const dead = screen.getByRole('region', { name: /^Dead deliveries/ });
		expect(within(dead).getByText('550')).toBeTruthy();
	});

	it('opens a cycle to show each cluster and why one was left out', async () => {
		renderPage();
		const cycles = await screen.findByRole('region', { name: /^Cycles/ });
		fireEvent.click(within(cycles).getByRole('button', { name: '1 due, 1 skipped' }));
		const upgrades = within(cycles).getByRole('list', { name: 'Upgrades in org-1:2026-12' });
		expect(within(upgrades).getByText(/exception exc-1 excludes it/)).toBeTruthy();
	});

	it('leaves the status report out, quietly, where central manager does not serve it yet', async () => {
		statusAnswer = () => Promise.reject(refusal(404, 'Report not found'));
		renderPage();
		expect(await screen.findByRole('region', { name: /^Due/ })).toBeTruthy();
		await waitFor(() => expect(get).toHaveBeenCalledWith('/Admin/Upgrade/status', expect.anything()));
		await act(async () => {});
		expect(screen.queryByRole('heading', { name: 'Status' })).toBeNull();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('offers no change without upgradePolicy:manage', async () => {
		renderPage();
		await screen.findByText('windowStartHourUtc');
		expect(screen.queryByRole('button', { name: 'Change mode' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Edit settings' })).toBeNull();
	});

	it('offers the changes to an account granted upgradePolicy:manage', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		renderPage();
		expect(await screen.findByRole('button', { name: 'Change mode' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Edit settings' })).toBeTruthy();
	});

	it('shows a refused mode in the dialog as central manager words it, with no toast', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		patch.mockRejectedValue(
			refusal(409, 'Automatic upgrades run live only on Harper 5.4.0 or later; this one runs 5.3.1'),
		);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Change mode' }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Mode'), { target: { value: 'free' } });
		expect(within(dialog).getByText(/posts notices and starts upgrades/)).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set to free' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSettings/', { mode: 'free' });
		expect(
			await within(dialog).findByText('Automatic upgrades run live only on Harper 5.4.0 or later; this one runs 5.3.1'),
		).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('sends only the settings changed, and shows an invalid one as refused', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		patch.mockRejectedValue(refusal(400, '"windowStartHourUtc" must be less than or equal to 24'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Edit settings' }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('windowStartHourUtc'), { target: { value: '30' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSettings/', { settings: { windowStartHourUtc: 30 } });
		expect(await within(dialog).findByText('"windowStartHourUtc" must be less than or equal to 24')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('surfaces a refused stored mode and settings set aside', async () => {
		settingsAnswer = async () => ({
			data: { ...SETTINGS, mode: 'off', refusedMode: 'all', invalidSettings: '"stuckDays" must be a number' },
		});
		renderPage();
		expect(await screen.findByText('Stored mode refused')).toBeTruthy();
		expect(screen.getByText(/“all”/)).toBeTruthy();
		expect(screen.getByText(/"stuckDays" must be a number/)).toBeTruthy();
	});
	it('keeps a change another operator made while the editor was open', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		patch.mockResolvedValue({ data: SETTINGS });
		const queryClient = renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Edit settings' }));
		const dialog = await screen.findByRole('dialog');
		await act(async () => {
			queryClient.setQueryData(['fabric-admin', 'upgrades', 'settings'], {
				...SETTINGS,
				settings: { ...SETTINGS.settings, windowStartHourUtc: 17 },
			});
		});
		fireEvent.click(within(dialog).getByLabelText('freeTierNotices'));
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSettings/', { settings: { freeTierNotices: true } });
	});

	it('stays open while a change is in flight, so its answer is still shown', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		let answer: (value: unknown) => void = () => undefined;
		patch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Change mode' }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Mode'), { target: { value: 'off' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set to off' }));
		});
		await within(dialog).findByRole('button', { name: 'Saving…' });
		fireEvent.keyDown(dialog, { key: 'Escape' });
		expect(screen.getByRole('dialog')).toBe(dialog);
		await act(async () => answer({ data: '<html></html>' }));
		expect(await within(dialog).findByText(/answered with something other than the settings/)).toBeTruthy();
	});

	it('shows no rows of the last month while the next one loads', async () => {
		renderPage();
		expect(await screen.findByRole('region', { name: /^Due/ })).toBeTruthy();
		planAnswer = () => new Promise(() => undefined);
		fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
		expect(screen.queryByRole('region', { name: /^Due/ })).toBeNull();
		expect(get).toHaveBeenCalledWith(
			expect.stringMatching(/^\/Admin\/Upgrade\/plan\?month=\d{4}-\d{2}$/),
			expect.anything(),
		);
	});

	it('says when a refresh failed instead of passing old data off as current', async () => {
		const queryClient = renderPage();
		expect(await screen.findByRole('region', { name: /^Due/ })).toBeTruthy();
		planAnswer = () => Promise.reject(refusal(503, 'Service unavailable'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'plan'] });
		});
		expect(await screen.findByText("Couldn't refresh the plan; showing the last one loaded.")).toBeTruthy();
	});
	it('refuses to send a setting someone else changed since the editor opened', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Edit settings' }));
		const dialog = await screen.findByRole('dialog');
		settingsAnswer = async () => ({
			data: { ...SETTINGS, settings: { ...SETTINGS.settings, windowStartHourUtc: 16 } },
		});
		fireEvent.change(within(dialog).getByLabelText('windowStartHourUtc'), { target: { value: '18' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' }));
		});
		expect(await within(dialog).findByText(/windowStartHourUtc was changed to 16 since this editor opened/))
			.toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('shows the mode central manager acknowledged at once, so the next change starts from it', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		patch.mockResolvedValue({ data: { ...SETTINGS, mode: 'free', modeSetBy: 'sky@harperdb.io' } });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Change mode' }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Mode'), { target: { value: 'free' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set to free' }));
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(screen.getByText("The free tier's rounds run live. Every other cycle is planned as a dry run."))
			.toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Change mode' }));
		const next = await screen.findByRole('dialog');
		fireEvent.change(within(next).getByLabelText('Mode'), { target: { value: 'off' } });
		expect((within(next).getByRole('button', { name: 'Set to off' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('refuses a plan answered for another month', async () => {
		planAnswer = async () => ({ data: { ...PLAN, month: '1999-01' } });
		renderPage();
		expect(await screen.findByText(/Central manager answered with the plan for 1999-01/)).toBeTruthy();
		expect(screen.queryByRole('region', { name: /^Due/ })).toBeNull();
	});

	it('stops showing a loaded report once central manager refuses the account', async () => {
		const queryClient = renderPage();
		expect(await screen.findByRole('region', { name: /^Behind/ })).toBeTruthy();
		statusAnswer = () => Promise.reject(refusal(403, 'Forbidden'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'status'] });
		});
		expect(await screen.findByText(/Couldn't load the status report. This needs upgrade:read./)).toBeTruthy();
		expect(screen.queryByRole('region', { name: /^Behind/ })).toBeNull();
	});

	it('shows a later failure of a status report it had found missing', async () => {
		statusAnswer = () => Promise.reject(refusal(404, 'Report not found'));
		const queryClient = renderPage();
		await screen.findByRole('region', { name: /^Due/ });
		await waitFor(() => expect(get).toHaveBeenCalledWith('/Admin/Upgrade/status', expect.anything()));
		statusAnswer = () => Promise.reject(refusal(503, 'Service unavailable'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'status'] });
		});
		expect(await screen.findByText(/Couldn't load the status report/)).toBeTruthy();
	});
});
