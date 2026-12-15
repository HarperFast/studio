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
vi.mock('@tanstack/react-router', () => import('@/features/admin/testing/routerMock'));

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
				skipReason: 'An upgrade exception (exception uex-1 excludes it).',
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
		reason: 'An upgrade exception (exception uex-1 excludes it).',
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
let exceptionsAnswer: () => Promise<unknown>;
let otherAnswer: (url: string) => Promise<unknown>;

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
	planAnswer = async (url) => ({ data: { ...PLAN, month: new URL(url, 'http://cm').searchParams.get('month') } });
	exceptionsAnswer = async () => ({ data: [] });
	otherAnswer = (url) => Promise.reject(new Error(`unexpected GET ${url}`));
	get.mockImplementation((url: string) => {
		if (url === '/Admin/UpgradeSettings/') { return settingsAnswer(); }
		if (url.startsWith('/Admin/Upgrade/plan')) { return planAnswer(url); }
		if (url === '/Admin/Upgrade/status') { return statusAnswer(); }
		if (url === '/Admin/UpgradeException/') { return exceptionsAnswer(); }
		return otherAnswer(url);
	});
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function renderPage() {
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

/** A report found by its heading: the section around it holds the description, the table and the pager. */
const report = async (name: RegExp) => (await screen.findByRole('heading', { name })).closest('section')!;
const queryReport = (name: RegExp) => screen.queryByRole('heading', { name })?.closest('section') ?? null;

describe('UpgradesOverview', () => {
	it('says so, and shows nothing else, where central manager does not serve the routes', async () => {
		settingsAnswer = () => Promise.reject(refusal(404, 'Not found'));
		renderPage();
		expect(await screen.findByText(/Automatic upgrades aren't available on this Central Manager yet/)).toBeTruthy();
		expect(screen.queryByText('Mode')).toBeNull();
		expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/Admin/Upgrade/'), expect.anything());
		expect(toastError).not.toHaveBeenCalled();
	});

	it('shows the mode, settings, what is due, everything skipped and the status report', async () => {
		renderPage();
		expect(await screen.findByText('Every cycle is planned and reported. Nothing is sent and nothing is started.'))
			.toBeTruthy();
		expect(screen.getByText('Window opens')).toBeTruthy();

		const due = await report(/^Due/);
		expect(within(due).getByText('clu-stage')).toBeTruthy();
		expect(within(due).getByText('outside the window')).toBeTruthy();
		expect(within(due).getByText('2026-12-08 15:00 UTC')).toBeTruthy();

		const skipped = await report(/^Skipped ·/);
		expect(within(skipped).getByText('clu-held')).toBeTruthy();
		expect(within(skipped).getByRole('link', { name: 'uex-1' }).getAttribute('href')).toBe(
			'/admin/upgrades/exceptions?exception=uex-1',
		);

		const behind = await report(/^Below minimum version/);
		expect(within(behind).getByText('clu-old')).toBeTruthy();
		expect(within(behind).getByText('5.2.0')).toBeTruthy();
		const dead = await report(/^Notice delivery failed/);
		expect(within(dead).getByText('550')).toBeTruthy();
	});

	it('opens a cycle to show each cluster and why one was left out', async () => {
		renderPage();
		const cycles = await report(/^Cycles/);
		const open = within(cycles).getByRole('button', { name: 'Show the 2 cluster upgrades of org-1:2026-12' });
		expect(open.textContent).toBe('1 due, 1 skipped');
		fireEvent.click(open);
		const upgrades = within(cycles).getByRole('table', { name: 'Cluster upgrades of org-1:2026-12' });
		expect(within(upgrades).getByText('clu-held')).toBeTruthy();
		expect(within(upgrades).getByRole('link', { name: 'uex-1' })).toBeTruthy();
	});

	it('leaves the status report out, quietly, where central manager does not serve it yet', async () => {
		statusAnswer = () => Promise.reject(refusal(404, 'Report not found'));
		renderPage();
		expect(await report(/^Due/)).toBeTruthy();
		await waitFor(() => expect(get).toHaveBeenCalledWith('/Admin/Upgrade/status', expect.anything()));
		await act(async () => {});
		expect(screen.queryByRole('heading', { name: 'Status' })).toBeNull();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('offers no change without upgradePolicy:manage', async () => {
		renderPage();
		await screen.findByText('Window opens');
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
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set to Free tier only' }));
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
		fireEvent.change(within(dialog).getByLabelText('Window opens'), { target: { value: '30' } });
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
		fireEvent.click(within(dialog).getByLabelText('Notices to free-only organizations'));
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
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set to Off' }));
		});
		await within(dialog).findByRole('button', { name: 'Saving…' });
		fireEvent.keyDown(dialog, { key: 'Escape' });
		expect(screen.getByRole('dialog')).toBe(dialog);
		await act(async () => answer({ data: '<html></html>' }));
		expect(await within(dialog).findByText(/answered the change with something other than the settings/)).toBeTruthy();
	});

	it('shows no rows of the last month while the next one loads', async () => {
		renderPage();
		expect(await report(/^Due/)).toBeTruthy();
		planAnswer = () => new Promise(() => undefined);
		fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
		expect(queryReport(/^Due/)).toBeNull();
		expect(get).toHaveBeenCalledWith(
			expect.stringMatching(/^\/Admin\/Upgrade\/plan\?month=\d{4}-\d{2}$/),
			expect.anything(),
		);
	});

	it('says when a refresh failed instead of passing old data off as current', async () => {
		const queryClient = renderPage();
		expect(await report(/^Due/)).toBeTruthy();
		planAnswer = () => Promise.reject(refusal(503, 'Service unavailable'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'plan'] });
		});
		expect(await screen.findByText(/Couldn't refresh the plan. Showing what loaded at \d{4}-\d{2}-\d{2}/)).toBeTruthy();
		planAnswer = async (url) => ({ data: { ...PLAN, month: new URL(url, 'http://cm').searchParams.get('month') } });
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		});
		await waitFor(() => expect(screen.queryByText(/Couldn't refresh the plan/)).toBeNull());
	});
	it('refuses to send a setting someone else changed since the editor opened', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Edit settings' }));
		const dialog = await screen.findByRole('dialog');
		settingsAnswer = async () => ({
			data: { ...SETTINGS, settings: { ...SETTINGS.settings, windowStartHourUtc: 16 } },
		});
		fireEvent.change(within(dialog).getByLabelText('Window opens'), { target: { value: '18' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' }));
		});
		expect(await within(dialog).findByText(/windowStartHourUtc was changed to 16 since this editor opened/))
			.toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('shows the mode central manager acknowledged at once, so the next change starts from it', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		const acknowledged = { ...SETTINGS, mode: 'free', modeSetBy: 'usr-sky' };
		patch.mockImplementation(async () => {
			settingsAnswer = async () => ({ data: acknowledged });
			return { data: acknowledged };
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Change mode' }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Mode'), { target: { value: 'free' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Set to Free tier only' }));
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(screen.getByText("The free tier's rounds run live. Every other cycle is planned as a dry run."))
			.toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Change mode' }));
		const next = await screen.findByRole('dialog');
		fireEvent.change(within(next).getByLabelText('Mode'), { target: { value: 'off' } });
		expect((within(next).getByRole('button', { name: 'Set to Off' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('refuses a plan answered for another month', async () => {
		planAnswer = async () => ({ data: { ...PLAN, month: '1999-01' } });
		renderPage();
		expect(await screen.findByText(/Central manager answered with the plan for 1999-01/)).toBeTruthy();
		expect(queryReport(/^Due/)).toBeNull();
	});

	it('stops showing a loaded report once central manager refuses the account', async () => {
		const queryClient = renderPage();
		expect(await report(/^Below minimum version/)).toBeTruthy();
		statusAnswer = () => Promise.reject(refusal(403, 'Forbidden'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'status'] });
		});
		expect(await screen.findByText(/Couldn't load the status report. This needs upgrade:read./)).toBeTruthy();
		expect(queryReport(/^Below minimum version/)).toBeNull();
	});

	it('shows a later failure of a status report it had found missing', async () => {
		statusAnswer = () => Promise.reject(refusal(404, 'Report not found'));
		const queryClient = renderPage();
		await report(/^Due/);
		await waitFor(() => expect(get).toHaveBeenCalledWith('/Admin/Upgrade/status', expect.anything()));
		statusAnswer = () => Promise.reject(refusal(503, 'Service unavailable'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'status'] });
		});
		expect(await screen.findByText(/Couldn't load the status report/)).toBeTruthy();
	});

	it('labels each setting with its unit and meaning, groups them, and shows a key it does not know by name', async () => {
		settingsAnswer = async () => ({
			data: {
				...SETTINGS,
				settings: {
					noticeLeadBusinessDays: 5,
					freeTierPerHost: 0,
					minimumHostManagerVersion: null,
					upgradeChecks: 'automatic',
					windowStartHourUtc: 15,
					brandNewSetting: 7,
				},
			},
		});
		renderPage();
		const notice = await screen.findByRole('region', { name: 'Notice and gaps' });
		expect(within(notice).getByText('Notice lead time')).toBeTruthy();
		expect(within(notice).getByText('5 business days')).toBeTruthy();
		expect(screen.getByText('0: no limit')).toBeTruthy();
		expect(screen.getByText('Not set: no minimum')).toBeTruthy();
		expect(screen.getByText('Scheduled and staff upgrades')).toBeTruthy();
		expect(screen.getByText('15:00 UTC')).toBeTruthy();
		expect(within(screen.getByRole('region', { name: 'Other' })).getByText('brandNewSetting')).toBeTruthy();
		expect(screen.queryByText('noticeLeadBusinessDays')).toBeNull();
	});

	it('keeps Save off until a setting changes, and marks a number box that holds no number', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Edit settings' }));
		const dialog = await screen.findByRole('dialog');
		expect((within(dialog).getByRole('button', { name: 'No changes to save' }) as HTMLButtonElement).disabled).toBe(
			true,
		);
		fireEvent.change(within(dialog).getByLabelText('Window opens'), { target: { value: 'soon' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' }));
		expect(within(dialog).getByText('Needs a number.')).toBeTruthy();
		expect(within(dialog).getByLabelText('Window opens').getAttribute('aria-invalid')).toBe('true');
		expect(patch).not.toHaveBeenCalled();
	});

	it('names the person who set the mode, and the modes by what they do', async () => {
		settingsAnswer = async () => ({
			data: { ...SETTINGS, mode: 'standard', modeSetBy: 'usr-sky', modeSetAt: '2026-12-01T10:00:00.000Z' },
		});
		otherAnswer = (url) =>
			url === '/Admin/User/usr-sky'
				? Promise.resolve({ data: { id: 'usr-sky', email: 'sky@harperdb.io', firstname: 'Sky', lastname: 'Admin' } })
				: Promise.reject(new Error(`unexpected GET ${url}`));
		renderPage();
		expect(await screen.findByText('Free tier and standard track')).toBeTruthy();
		expect(await screen.findByText('Sky Admin')).toBeTruthy();
		expect(screen.queryByText('usr-sky')).toBeNull();
	});

	it('says why a due row has not started, and names a production row’s stage cluster beside it', async () => {
		granted = new Set(['upgrade:read', 'org:read', 'cluster:read']);
		planAnswer = async (url) => ({
			data: {
				...PLAN,
				month: new URL(url, 'http://cm').searchParams.get('month'),
				cycles: [{
					id: 'free:r12',
					organizationId: null,
					status: 'production',
					dryRun: false,
					upgrades: [
						{
							clusterId: 'clu-s',
							organizationId: 'org-1',
							role: 'stage',
							status: 'due',
							scheduledAt: '2099-01-02T15:00:00.000Z',
						},
						{
							clusterId: 'clu-p',
							organizationId: 'org-1',
							role: 'free',
							status: 'due',
							scheduledAt: '2099-01-05T15:00:00.000Z',
						},
					],
				}],
			},
		});
		otherAnswer = (url) =>
			url.startsWith('/Admin/Organization/?id=org-1&')
				? Promise.resolve({
					data: [{
						id: 'org-1',
						name: 'Acme Corp',
						clusters: [
							{ id: 'clu-s', name: 'acme-stage', upgradeBeforeClusterId: 'clu-p' },
							{ id: 'clu-p', name: 'acme-prod', upgradeAfterClusterId: 'clu-s' },
						],
					}],
				})
				: Promise.reject(new Error(`unexpected GET ${url}`));
		renderPage();
		const due = await report(/^Due/);
		expect(within(due).getByText(/Only clusters whose cycle has reached its stage step/)).toBeTruthy();
		expect(await within(due).findByText('Not due yet: scheduled for 2099-01-02 15:00 UTC.')).toBeTruthy();
		const [, stage, production] = within(due).getAllByRole('row');
		expect(await within(production).findByText(/Its stage cluster, as last read/)).toBeTruthy();
		expect(within(production).getByText('Not due yet: scheduled for 2099-01-05 15:00 UTC.')).toBeTruthy();
		expect(within(production).getAllByRole('link', { name: 'acme-stage' })).toHaveLength(1);
		expect(within(production).getByRole('link', { name: 'acme-prod' })).toBeTruthy();
		expect(within(stage).queryByText(/Its stage cluster/)).toBeNull();
	});

	it('pages a long report and keeps ids off the primary line once names are known', async () => {
		planAnswer = async (url) => ({
			data: {
				...PLAN,
				month: new URL(url, 'http://cm').searchParams.get('month'),
				cycles: [{
					...PLAN.cycles[0],
					upgrades: Array.from({ length: 30 }, (_, index) => ({
						clusterId: `clu-${String(index).padStart(2, '0')}`,
						organizationId: 'org-1',
						role: 'production',
						status: 'due',
						scheduledAt: `2099-01-${String(index + 1).padStart(2, '0')}T15:00:00.000Z`,
					})),
				}],
			},
		});
		renderPage();
		const due = await report(/^Due/);
		expect(within(due).getByText('1–10 of 30')).toBeTruthy();
		expect(within(due).getAllByRole('row')).toHaveLength(11);
		fireEvent.click(within(due).getByRole('button', { name: 'Next' }));
		expect(within(due).getByText('clu-10')).toBeTruthy();
		expect(within(due).queryByText('clu-00')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
		await screen.findByRole('heading', { name: /^Plan for / });
		fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
		const back = await report(/^Due/);
		expect(await within(back).findByText('clu-00')).toBeTruthy();
	});

	it('shows in-flight cycles first, and a refused emergency as refused, with its clusters, without expanding', async () => {
		planAnswer = async (url) => ({
			data: {
				...PLAN,
				month: new URL(url, 'http://cm').searchParams.get('month'),
				cycles: [
					PLAN.cycles[0],
					{
						id: 'emergency:1',
						organizationId: 'org-2',
						kind: 'emergency',
						status: 'done',
						upgrades: [
							{
								clusterId: 'clu-e',
								organizationId: 'org-2',
								status: 'skipped',
								skipCode: 'refused',
								toVersion: '5.4.3',
							},
						],
					},
				],
			},
		});
		renderPage();
		const cycles = await report(/^Cycles/);
		expect(within(cycles).queryByText('emergency')).toBeNull();
		fireEvent.click(within(cycles).getByRole('button', { name: 'Done or skipped (1)' }));
		const row = within(cycles).getAllByRole('row')[1];
		expect(within(row).getByText('Refused')).toBeTruthy();
		expect(within(row).queryByText('Done')).toBeNull();
		expect(within(row).getByText('clu-e')).toBeTruthy();
		expect(within(row).getByText('→ 5.4.3: refused')).toBeTruthy();
	});

	it('counts each month’s skips in the status report and shows them in the plan, not twice', async () => {
		statusAnswer = async () => ({
			data: {
				...STATUS,
				skipped: [
					{ ...PLAN.skipped[0], month: '2026-12' },
					{ ...PLAN.skipped[0], month: '2026-11' },
					{ ...PLAN.skipped[0], clusterId: 'clu-x', month: '2026-11' },
				],
			},
		});
		renderPage();
		const counts = await screen.findByRole('region', { name: 'Skipped' });
		expect(within(counts).getByText('2 in Nov 2026')).toBeTruthy();
		expect(within(counts).queryByRole('table')).toBeNull();
		await act(async () => {
			fireEvent.click(within(counts).getByRole('button', { name: 'Show Nov 2026 in the plan' }));
		});
		expect(get).toHaveBeenCalledWith('/Admin/Upgrade/plan?month=2026-11', expect.anything());
		expect(await screen.findByRole('heading', { name: 'Plan for Nov 2026' })).toBeTruthy();
	});

	it('counts the exceptions past their review date and links to them, instead of listing them here', async () => {
		exceptionsAnswer = async () => ({
			data: [{
				id: 'uex-1',
				organizationId: 'org-1',
				kind: 'exclude',
				reviewDueAt: '2020-01-01T00:00:00.000Z',
				endedAt: null,
			}],
		});
		renderPage();
		expect(await screen.findByText('1 exception is past their review date')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Exceptions' }).getAttribute('href')).toBe(
			'/admin/upgrades/exceptions?show=overdue',
		);
		expect(screen.queryByRole('region', { name: /Exceptions past their review date/ })).toBeNull();
	});

	it('says when it could not check for overdue exceptions, rather than showing nothing', async () => {
		exceptionsAnswer = () => Promise.reject(refusal(503, 'Service unavailable'));
		renderPage();
		expect(await screen.findByText(/Couldn't check for exceptions past their review date/)).toBeTruthy();
	});

	it('keeps the stage cluster beside the timing, never as the reason, whatever its own row says', async () => {
		granted = new Set(['upgrade:read', 'org:read']);
		planAnswer = async (url) => ({
			data: {
				...PLAN,
				month: new URL(url, 'http://cm').searchParams.get('month'),
				cycles: [{
					id: 'free:r12',
					organizationId: null,
					status: 'production',
					upgrades: [
						{ clusterId: 'clu-s', organizationId: 'org-1', role: 'stage', status: 'done' },
						{
							clusterId: 'clu-p',
							organizationId: 'org-1',
							role: 'free',
							status: 'due',
							scheduledAt: '2099-01-05T15:00:00.000Z',
						},
					],
				}],
			},
		});
		otherAnswer = (url) =>
			url.startsWith('/Admin/Organization/?id=org-1&')
				? Promise.resolve({
					data: [{
						id: 'org-1',
						name: 'Acme Corp',
						clusters: [
							{ id: 'clu-s', name: 'acme-stage', upgradeBeforeClusterId: 'clu-p' },
							{ id: 'clu-p', name: 'acme-prod', upgradeAfterClusterId: 'clu-s' },
						],
					}],
				})
				: Promise.reject(new Error(`unexpected GET ${url}`));
		renderPage();
		const due = await report(/^Due/);
		expect(await within(due).findByText('acme-prod')).toBeTruthy();
		expect(within(due).getByText('Not due yet: scheduled for 2099-01-05 15:00 UTC.')).toBeTruthy();
		expect(await within(due).findByText(/Its stage cluster, as last read/)).toBeTruthy();
		expect(within(due).queryByText(/upgrades first/)).toBeNull();
	});

	it('shows a skip reason central manager sent as something other than text, instead of failing the page', async () => {
		planAnswer = async (url) => ({
			data: {
				...PLAN,
				month: new URL(url, 'http://cm').searchParams.get('month'),
				skipped: [{ ...PLAN.skipped[0], reason: 503 }],
			},
		});
		renderPage();
		const skipped = await report(/^Skipped ·/);
		expect(within(skipped).getByText('503')).toBeTruthy();
	});

	it('keeps the overdue count through a failed refresh, and says it is from the last read', async () => {
		exceptionsAnswer = async () => ({
			data: [{ id: 'uex-1', organizationId: 'org-1', kind: 'exclude', reviewDueAt: '2020-01-01T00:00:00.000Z' }],
		});
		const queryClient = renderPage();
		expect(await screen.findByText('1 exception is past their review date')).toBeTruthy();
		exceptionsAnswer = () => Promise.reject(refusal(503, 'Service unavailable'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'exceptions'] });
		});
		expect(await screen.findByText(/This count is from the last read; refreshing it failed/)).toBeTruthy();
		expect(screen.getByText('1 exception is past their review date')).toBeTruthy();
	});

	it('leaves out a status row that is not a record, instead of failing the page', async () => {
		statusAnswer = async () => ({
			data: {
				...STATUS,
				behind: [null, ...STATUS.behind, { version: '5.0.0' }],
				deadDeliveries: [{
					...STATUS.deadDeliveries[0],
					organizationId: { id: 'org-2' },
					notificationId: [{ id: 'n' }],
				}],
			},
		});
		renderPage();
		const behind = await report(/^Below minimum version/);
		expect(within(behind).getAllByRole('row')).toHaveLength(2);
		expect(within(behind).getByText('clu-old')).toBeTruthy();
		expect(within(await report(/^Notice delivery failed/)).getByText('550')).toBeTruthy();
	});
});

describe('UpgradesOverview: reasons, holds and names', () => {
	const monthOf = (url: string) => new URL(url, 'http://cm').searchParams.get('month');
	const planWith = (upgrades: object[], extra: object = {}) => async (url: string) => ({
		data: {
			...PLAN,
			month: monthOf(url),
			cycles: [{ id: 'org-1:2026-12', organizationId: 'org-1', status: 'production', upgrades }],
			skipped: [],
			...extra,
		},
	});
	const due = (clusterId: string, extra: object = {}) => ({
		clusterId,
		organizationId: 'org-1',
		role: 'production',
		status: 'due',
		scheduledAt: '2099-01-05T15:00:00.000Z',
		...extra,
	});
	const named = (clusters: object[]) => (url: string) =>
		url.startsWith('/Admin/Organization/?id=org-1&')
			? Promise.resolve({ data: [{ id: 'org-1', name: 'Acme Corp', clusters }] })
			: Promise.reject(new Error(`unexpected GET ${url}`));
	const rowOf = async (section: Promise<HTMLElement>, text: string) =>
		(await within(await section).findByText(text)).closest('tr')!;

	it('says a production row is held once its stage cluster failed, and waiting while it runs', async () => {
		granted = new Set(['upgrade:read', 'org:read', 'cluster:read']);
		planAnswer = planWith([
			due('clu-p1', {
				stageClusterId: 'clu-s1',
				waitingOn: { outcome: 'held', reason: 'Its stage cluster failed its health check.' },
			}),
			due('clu-p2', { stageClusterId: 'clu-s2', waitingOn: { outcome: 'waiting', reason: null } }),
			due('clu-p3', { stageClusterId: 'clu-elsewhere', waitingOn: { outcome: 'waiting' } }),
			due('clu-p4'),
		]);
		otherAnswer = named([
			{ id: 'clu-p1', name: 'prod-1' },
			{ id: 'clu-p2', name: 'prod-2' },
			{ id: 'clu-p3', name: 'prod-3' },
			{ id: 'clu-p4', name: 'prod-4' },
			{ id: 'clu-s1', name: 'stage-1' },
			{ id: 'clu-s2', name: 'stage-2' },
		]);
		renderPage();
		const held = await rowOf(report(/^Due/), 'prod-1');
		expect(within(held).getByText(/^Held: its stage cluster/).textContent).toBe(
			'Held: its stage cluster stage-1 failed',
		);
		expect(within(held).getByRole('link', { name: 'stage-1' })).toBeTruthy();
		expect(within(held).getByText('Its stage cluster failed its health check.')).toBeTruthy();
		expect(within(held).getByText('Not due yet: scheduled for 2099-01-05 15:00 UTC.')).toBeTruthy();
		const waiting = await rowOf(report(/^Due/), 'prod-2');
		expect(within(waiting).getByText(/^Waiting for its stage cluster/).textContent).toBe(
			'Waiting for its stage cluster stage-2',
		);
		const linked = await rowOf(report(/^Due/), 'prod-3');
		expect(within(linked).getByText(/^Waiting for its stage cluster/).textContent).toBe(
			'Waiting for its stage cluster clu-elsewhere (in a linked organization)',
		);
		expect(within(linked).queryByText('Cluster removed')).toBeNull();
		const plain = await rowOf(report(/^Due/), 'prod-4');
		expect(within(plain).queryByText(/Held:|Waiting for its stage cluster/)).toBeNull();
		expect(within(plain).getByText('Not due yet: scheduled for 2099-01-05 15:00 UTC.')).toBeTruthy();
	});

	it('adds nothing for a hold central manager words in a way it does not know', async () => {
		planAnswer = planWith([due('clu-p1', { stageClusterId: 'clu-s1', waitingOn: { outcome: 'paused' } })]);
		renderPage();
		const row = await rowOf(report(/^Due/), 'clu-p1');
		expect(within(row).queryByText(/Held:|Waiting for its stage cluster/)).toBeNull();
	});

	it('names a stage only within the row’s own organization, not one a link into another points at', async () => {
		granted = new Set(['upgrade:read', 'org:read']);
		planAnswer = planWith([due('clu-p')]);
		otherAnswer = named([{ id: 'clu-p', name: 'acme-prod', upgradeAfterClusterId: 'clu-other-org' }]);
		renderPage();
		const row = await rowOf(report(/^Due/), 'acme-prod');
		expect(within(row).queryByText(/Its stage cluster/)).toBeNull();
	});

	it('tells a start that was interrupted from one still to come', async () => {
		planAnswer = planWith([
			due('clu-gone', { scheduledAt: '2026-01-05T15:00:00.000Z', waitReason: 'Queued behind another start.' }),
			due('clu-next', { scheduledAt: '2026-01-05T15:00:00.000Z' }),
		]);
		statusAnswer = async () => ({
			data: {
				...STATUS,
				interrupted: [{
					id: 'cup-1',
					clusterId: 'clu-gone',
					cycleId: 'org-1:2026-12',
					scheduledAt: '2026-01-05T15:00:00.000Z',
					reason: 'Never started: the request that queued it stopped before it, or its start failed outright.',
				}],
			},
		});
		renderPage();
		const interrupted = await rowOf(report(/^Due/), 'clu-gone');
		expect(
			await within(interrupted).findByText(
				'Interrupted. Never started: the request that queued it stopped before it, or its start failed outright.',
			),
		).toBeTruthy();
		const next = await rowOf(report(/^Due/), 'clu-next');
		expect(within(next).getByText('Due now; not started yet.')).toBeTruthy();
	});

	it('drops what the status report said about a start once the account is refused it', async () => {
		planAnswer = planWith([due('clu-gone', { scheduledAt: '2026-01-05T15:00:00.000Z' })]);
		statusAnswer = async () => ({
			data: { ...STATUS, interrupted: [{ id: 'cup-1', clusterId: 'clu-gone', cycleId: 'org-1:2026-12' }] },
		});
		const queryClient = renderPage();
		const row = await rowOf(report(/^Due/), 'clu-gone');
		expect(await within(row).findByText('Interrupted. It never started.')).toBeTruthy();
		statusAnswer = () => Promise.reject(refusal(403, 'Forbidden'));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'status'] });
		});
		expect(await within(row).findByText('Due now; not started yet.')).toBeTruthy();
	});

	it('shows why a cluster was skipped in words, with central manager’s code beside it', async () => {
		planAnswer = planWith([], {
			skipped: [
				{ cycleId: 'org-1:2026-12', organizationId: 'org-1', clusterId: 'clu-a', status: 'skipped', code: 'refused' },
				{ cycleId: 'org-1:2026-12', organizationId: 'org-1', clusterId: 'clu-b', status: 'skipped', code: 'new-one' },
			],
		});
		renderPage();
		const refused = await rowOf(report(/^Skipped ·/), 'clu-a');
		expect(within(refused).getByText('Skipped: Start refused')).toBeTruthy();
		expect(within(refused).getByText('refused')).toBeTruthy();
		const unknown = await rowOf(report(/^Skipped ·/), 'clu-b');
		expect(within(unknown).getByText('Skipped')).toBeTruthy();
		expect(within(unknown).getByText('new-one')).toBeTruthy();
	});

	it('shows a failure in words, its codes and error under it, and an unknown code as it came', async () => {
		statusAnswer = async () => ({
			data: {
				...STATUS,
				failed: [
					{
						id: 'cup-1',
						clusterId: 'clu-a',
						failureCode: 'health-gate',
						failedCheck: 'component-load',
						error: 'The app failed to load.',
						finishedAt: '2026-12-09T17:00:00.000Z',
					},
					{ id: 'cup-2', clusterId: 'clu-b', failureCode: 'brand-new', finishedAt: '2026-12-09T17:00:00.000Z' },
				],
			},
		});
		renderPage();
		const failed = await report(/^Failed/);
		expect(within(failed).queryByRole('columnheader', { name: 'Error' })).toBeNull();
		const known = await rowOf(Promise.resolve(failed), 'clu-a');
		expect(within(known).getByText('Health check failed: a component did not load')).toBeTruthy();
		expect(within(known).getByText('health-gate: component-load')).toBeTruthy();
		expect(within(known).getByText('The app failed to load.')).toBeTruthy();
		const unknown = await rowOf(Promise.resolve(failed), 'clu-b');
		expect(within(unknown).getByText('brand-new')).toBeTruthy();
	});

	it('shows a terminated cluster as text marked terminated, not as a link to its page', async () => {
		granted = new Set(['upgrade:read', 'org:read', 'cluster:read']);
		planAnswer = planWith([due('clu-p'), due('clu-q')]);
		otherAnswer = named([
			{ id: 'clu-p', name: 'acme-prod', status: 'TERMINATED' },
			{ id: 'clu-q', name: 'acme-failed', status: 'FAILED', terminatedAt: '2026-12-01T00:00:00.000Z' },
		]);
		renderPage();
		const section = await report(/^Due/);
		expect(await within(section).findByText('acme-prod (terminated)')).toBeTruthy();
		expect(within(section).getByText('acme-failed (terminated)')).toBeTruthy();
		expect(within(section).queryByRole('link', { name: /acme-/ })).toBeNull();
	});

	it('leaves out plan entries and nested fields of the wrong shape, instead of failing the page', async () => {
		planAnswer = async (url) => ({
			data: {
				...PLAN,
				month: monthOf(url),
				cycles: [null, {
					id: 'org-1:2026-12',
					organizationId: 'org-1',
					status: 'production',
					pins: 'five',
					steps: 'none',
					upgrades: [null, due('clu-ok'), due('clu-epoch', { scheduledAt: 4102444800000, toVersion: { v: 5 } })],
				}, {
					id: 'org-2:2026-12',
					organizationId: 'org-2',
					status: 'production',
					steps: [null, { key: { toString: 0 }, at: { toString: 0 } }],
					upgrades: [due('clu-two')],
				}],
				spread: [null, { week: 2 }, { week: 1, weekday: 2, startHourUtc: 15, organizations: 4 }],
				builds: { '5.4.2': 'many', '5.4.3': 2 },
				skipped: [null, { status: 'skipped' }, { ...PLAN.skipped[0] }],
				overdueExceptions: [null],
			},
		});
		renderPage();
		expect(await within(await report(/^Due/)).findByText('clu-ok')).toBeTruthy();
		expect(within(await report(/^Due/)).getByText('clu-epoch')).toBeTruthy();
		expect(within(await report(/^Slot spread/)).getAllByRole('row')).toHaveLength(2);
		expect(within(await report(/^Builds/)).getAllByRole('row')).toHaveLength(2);
		fireEvent.click(screen.getByRole('button', { name: 'Show the 1 cluster upgrades of org-2:2026-12' }));
		expect(screen.getByRole('list', { name: 'Steps of org-2:2026-12' })).toBeTruthy();
		expect(within(await report(/^Skipped ·/)).getAllByRole('row')).toHaveLength(2);
	});

	it('edits a fixed-choice setting that has no value yet, from a placeholder', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage']);
		settingsAnswer = async () => ({ data: { ...SETTINGS, settings: { stageSkipsHoldProduction: null } } });
		patch.mockResolvedValue({ data: { ...SETTINGS, settings: { stageSkipsHoldProduction: 'any' } } });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Edit settings' }));
		const dialog = await screen.findByRole('dialog');
		const choice = within(dialog).getByLabelText('Stage skips that hold production');
		expect(within(choice).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual([
			'any',
			'none',
		]);
		fireEvent.change(choice, { target: { value: 'any' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSettings/', { settings: { stageSkipsHoldProduction: 'any' } });
	});
});
