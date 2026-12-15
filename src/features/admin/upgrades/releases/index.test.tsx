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
vi.mock('@/components/ui/select', () => import('@/features/admin/testing/nativeSelectMock'));
vi.mock('@tanstack/react-router', () => import('@/features/admin/testing/routerMock'));

import { routerSearch } from '@/features/admin/testing/routerMock';
import { chooseRowAction } from '@/features/admin/testing/rowActions';
import { ReleasesAdminPage } from './index';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

const RELEASES = [
	{
		id: '5.4.2',
		recommended: true,
		latest: true,
		stable: true,
		names: ['stable'],
		releasedAt: '2026-12-01T00:00:00.000Z',
		rollback: { withinMinor: true, toPreviousMinor: null, notes: 'no schema changes' },
	},
	{
		id: '5.4.1',
		recommended: true,
		names: ['next'],
		pausedAt: '2026-12-05T10:00:00.000Z',
		pausedBy: 'sky@harperdb.io',
		pauseReason: 'replication stall',
		rollback: null,
	},
];

let listAnswer: () => Promise<unknown>;
let planAnswer: () => Promise<unknown>;
let current: Record<string, unknown> = {};

const thisMonth = new Date().toISOString().slice(0, 7);
const PLAN = {
	mode: 'all',
	refusedMode: null,
	cycles: [
		{
			id: `org-1:${thisMonth}`,
			organizationId: 'org-1',
			status: 'production',
			dryRun: false,
			upgrades: [
				{ clusterId: 'clu-a', organizationId: 'org-1', role: 'stage', status: 'done', toVersion: '5.4.2' },
				{ clusterId: 'clu-b', organizationId: 'org-1', role: 'stage', status: 'done', toVersion: '5.4.2' },
				{ clusterId: 'clu-c', organizationId: 'org-1', role: 'production', status: 'done', toVersion: '5.4.2' },
				{ clusterId: 'clu-d', organizationId: 'org-1', role: 'stage', status: 'done', toVersion: '5.4.1' },
			],
		},
		{
			id: `org-2:${thisMonth}`,
			organizationId: 'org-2',
			status: 'production',
			dryRun: true,
			upgrades: [{ clusterId: 'clu-dry', organizationId: 'org-2', role: 'stage', status: 'done', toVersion: '5.4.2' }],
		},
	],
	spread: [],
	builds: {},
	skipped: [],
	overdueExceptions: [],
};

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	granted = new Set(['upgrade:read']);
	for (const mock of [get, patch, post, toastError]) { mock.mockReset(); }
	listAnswer = async () => ({ data: RELEASES });
	planAnswer = async () => ({ data: { ...PLAN, month: thisMonth } });
	routerSearch.current = {};
	current = Object.fromEntries(RELEASES.map((release) => [release.id, release]));
	get.mockImplementation((url: string) => {
		if (url === '/Admin/HarperRelease/') { return listAnswer(); }
		if (url.startsWith('/Admin/Upgrade/plan')) { return planAnswer(); }
		const one = url.match(/^\/Admin\/HarperRelease\/([^/]+)$/);
		if (one && current[decodeURIComponent(one[1])]) {
			return Promise.resolve({ data: current[decodeURIComponent(one[1])] });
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
			<ReleasesAdminPage />
		</QueryClientProvider>,
	);
}

const row = (version: string) => screen.findByRole('row', { name: version });

async function openFromRow(version: string, action: string) {
	await chooseRowAction(`Actions for ${version}`, action);
	return screen.findByRole(action === 'Unpause' ? 'alertdialog' : 'dialog');
}

describe('ReleasesAdminPage', () => {
	it('says so where central manager does not serve the release table', async () => {
		listAnswer = () => Promise.reject(refusal(404, 'Not found'));
		renderPage();
		expect(await screen.findByText(/The release table isn't available on this Central Manager yet/)).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('lists each release with its labels, rollback safety and pause', async () => {
		renderPage();
		const stable = await row('5.4.2');
		expect(within(stable).getByText('stable')).toBeTruthy();
		expect(within(stable).getByText('latest')).toBeTruthy();
		expect(within(stable).getByText('Within its minor: safe')).toBeTruthy();
		expect(within(stable).getByText('To the previous minor: unknown')).toBeTruthy();
		const paused = await row('5.4.1');
		expect(within(paused).getByText('replication stall')).toBeTruthy();
		expect(within(paused).getByText('sky@harperdb.io')).toBeTruthy();
	});

	it('marks which builds cycles deliver: recommended, and a recommended build that is paused', async () => {
		listAnswer = async () => ({ data: [...RELEASES, { id: '5.5.0-beta.1', recommended: false, names: [] }] });
		renderPage();
		expect(await screen.findByRole('columnheader', { name: 'Recommended for automatic upgrades' })).toBeTruthy();
		expect(within(await row('5.4.2')).getByText('Recommended')).toBeTruthy();
		expect(within(await row('5.4.1')).getByText('Recommended, paused')).toBeTruthy();
		expect(within(await row('5.5.0-beta.1')).getByText('Not recommended')).toBeTruthy();
		expect(screen.queryByText('Yes')).toBeNull();
	});

	it('pages a long release table, and filters it to the paused builds a link asks for', async () => {
		const many = Array.from({ length: 30 }, (_, index) => ({
			id: `5.3.${29 - index}`,
			recommended: true,
			names: [],
			...(index === 7 ? { pausedAt: '2026-12-01T00:00:00.000Z', pauseReason: 'stall' } : {}),
		}));
		listAnswer = async () => ({ data: many });
		renderPage();
		expect(await row('5.3.29')).toBeTruthy();
		expect(screen.queryByRole('row', { name: '5.3.4' })).toBeNull();
		expect(screen.getByText('1–25 of 30')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		expect(await row('5.3.4')).toBeTruthy();
		expect(screen.getByText('26–30 of 30')).toBeTruthy();
		cleanup();
		routerSearch.current = { state: 'paused' };
		renderPage();
		expect(await row('5.3.22')).toBeTruthy();
		expect(screen.getAllByRole('row')).toHaveLength(2);
	});

	it('offers no change without upgradePolicy:manage', async () => {
		renderPage();
		await row('5.4.2');
		expect(screen.queryByRole('button', { name: /Add release/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
	});

	it('adds a release, and shows a refusal as sent', async () => {
		granted.add('upgradePolicy:manage');
		post.mockRejectedValue(refusal(409, 'Release 5.4.3 already exists'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /Add release/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText('Version'), { target: { value: ' 5.4.3 ' } });
		fireEvent.change(within(dialog).getByLabelText('Released (UTC, optional)'), {
			target: { value: '2026-12-10T16:30' },
		});
		fireEvent.change(within(dialog).getByLabelText('Labels (comma separated)'), { target: { value: 'next, next,' } });
		fireEvent.change(within(dialog).getByLabelText('Rolling back within its minor'), { target: { value: 'safe' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Add release' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/HarperRelease/', {
			version: '5.4.3',
			releasedAt: '2026-12-10T16:30:00.000Z',
			names: ['next'],
			rollback: { withinMinor: true, toPreviousMinor: null, notes: null },
		});
		expect(await within(dialog).findByText('Release 5.4.3 already exists')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('sends only the labels that changed, and shows the refusal to leave no stable build', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockRejectedValue(
			refusal(409, 'The change would leave no unpaused build labeled stable'),
		);
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Labels and flags');
		const unchanged = () => within(dialog).queryByRole('button', { name: 'No changes to save' }) as HTMLButtonElement;
		expect(unchanged().disabled).toBe(true);
		fireEvent.change(within(dialog).getByLabelText(/Labels/), { target: { value: ' stable ,' } });
		expect(unchanged().disabled).toBe(true);
		fireEvent.change(within(dialog).getByLabelText(/Labels/), { target: { value: 'previous' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.2', { names: ['previous'] });
		expect(await within(dialog).findByText('The change would leave no unpaused build labeled stable')).toBeTruthy();
	});

	it('records rollback safety, unknown sent as null', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...RELEASES[1], rollback: { withinMinor: false } } });
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Rollback safety');
		fireEvent.change(within(dialog).getByLabelText('Rolling back within its minor'), { target: { value: 'unsafe' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.1', {
			rollback: { withinMinor: false, toPreviousMinor: null, notes: null },
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('names the build that loses a label, and the default for new clusters that moves, before saving', async () => {
		granted.add('upgradePolicy:manage');
		listAnswer = async () => ({ data: [...RELEASES, { id: '5.4.3', recommended: true, names: [] }] });
		renderPage();
		const unpaused = await openFromRow('5.4.3', 'Labels and flags');
		fireEvent.change(within(unpaused).getByLabelText(/Labels/), { target: { value: 'stable' } });
		expect(within(unpaused).getByText('The default for new clusters moves to 5.4.3, off 5.4.2.')).toBeTruthy();
		fireEvent.click(within(unpaused).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		const dialog = await openFromRow('5.4.1', 'Labels and flags');
		fireEvent.change(within(dialog).getByLabelText(/Labels/), { target: { value: 'next, stable' } });
		expect(within(dialog).getByText(/A paused build cannot become the default for new clusters/)).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('switch', { name: /Minimum/ }));
		expect(within(dialog).getByText(/The oldest 5.x build a cluster may be created with or updated to becomes 5.4.1/))
			.toBeTruthy();
	});

	it('pauses with a reason, offering no stage rollback without upgrade:run', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...RELEASES[0], pausedAt: '2026-12-14T00:00:00.000Z' } });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		expect(within(dialog).queryByRole('button', { name: 'Pause and start stage rollbacks' })).toBeNull();
		const pause = within(dialog).getByRole('button', { name: 'Pause' }) as HTMLButtonElement;
		expect(pause.disabled).toBe(true);
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'health gate failures' } });
		await act(async () => {
			fireEvent.click(pause);
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.2', {
			paused: true,
			pauseReason: 'health gate failures',
		});
	});

	it('with upgrade:run granted, rolls stage clusters back where the release marks it safe, and lists what stayed', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		patch.mockResolvedValue({
			data: {
				...RELEASES[0],
				pausedAt: '2026-12-14T00:00:00.000Z',
				stageRollback: {
					rolledBack: [{ clusterId: 'clu-a' }],
					notRolledBack: [{ clusterId: 'clu-b', reason: 'its production also finished on 5.4.2' }],
				},
			},
		});
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		const scope = await within(dialog).findByRole('list', { name: "Stage clusters in this month's plan" });
		expect(within(scope).getByText('clu-a')).toBeTruthy();
		expect(within(scope).getByText('clu-b')).toBeTruthy();
		expect(within(scope).queryByText('clu-dry')).toBeNull();
		expect(within(scope).queryByText('clu-d')).toBeNull();
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause and start stage rollbacks' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.2', {
			paused: true,
			pauseReason: 'bad build',
			rollbackStages: true,
		});
		const done = await screen.findByRole('dialog', { name: '5.4.2 is paused' });
		expect(within(done).getByText('Rollback started for 1, not for 1.')).toBeTruthy();
		expect(within(within(done).getByRole('list', { name: 'Rollback started' })).getByText('clu-a')).toBeTruthy();
		const stayed = within(done).getByRole('list', { name: 'No rollback started' });
		expect(within(stayed).getByText('clu-b')).toBeTruthy();
		expect(within(stayed).getByText(/its production also finished on 5.4.2/)).toBeTruthy();
	});

	it('lists a stage cluster the rollback report does not name, with its reason, instead of refusing the report', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		patch.mockResolvedValue({
			data: {
				...RELEASES[0],
				pausedAt: '2026-12-14T00:00:00.000Z',
				stageRollback: {
					rolledBack: [{ clusterId: 'clu-a' }],
					notRolledBack: [{ clusterId: 'clu-b', reason: 'still upgrading' }, { reason: 'it no longer runs 5.4.2' }],
				},
			},
		});
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(await within(dialog).findByRole('button', { name: 'Pause and start stage rollbacks' }));
		});
		const done = await screen.findByRole('dialog', { name: '5.4.2 is paused' });
		expect(within(done).getByText('Rollback started for 1, not for 2.')).toBeTruthy();
		const stayed = within(done).getByRole('list', { name: 'No rollback started' });
		expect(within(stayed).getByText('clu-b')).toBeTruthy();
		expect(within(stayed).getByText('A cluster the answer did not name')).toBeTruthy();
		expect(within(stayed).getByText('it no longer runs 5.4.2')).toBeTruthy();
	});

	it('sends a plain pause from the plain Pause button even where stage rollbacks are offered', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		patch.mockResolvedValue({ data: { ...RELEASES[0], pausedAt: '2026-12-14T00:00:00.000Z' } });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.2', { paused: true, pauseReason: 'bad build' });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('says when no stage cluster is eligible, before and after the pause', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		planAnswer = async () => ({ data: { ...PLAN, month: thisMonth, cycles: [] } });
		patch.mockResolvedValue({
			data: {
				...RELEASES[0],
				pausedAt: '2026-12-14T00:00:00.000Z',
				stageRollback: { rolledBack: [], notRolledBack: [] },
			},
		});
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		expect(await within(dialog).findByText("None in this month's plan:")).toBeTruthy();
		expect(within(dialog).getByText(/it shows no stage cluster finished on 5.4.2/)).toBeTruthy();
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause and start stage rollbacks' }));
		});
		const done = await screen.findByRole('dialog', { name: '5.4.2 is paused' });
		expect(within(done).getByText('No stage cluster was eligible: none finished on 5.4.2 this month.')).toBeTruthy();
	});

	it('offers no stage rollback for a release that marks no rollback safe', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		listAnswer = async () => ({ data: [{ ...RELEASES[0], rollback: { withinMinor: null, toPreviousMinor: false } }] });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		expect(within(dialog).queryByRole('button', { name: 'Pause and start stage rollbacks' })).toBeNull();
	});

	it('unpauses a paused release', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...RELEASES[1], pausedAt: null } });
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Unpause');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Unpause' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.1', { paused: false });
	});

	it('refuses an unpause when the release was paused again since the dialog opened', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Unpause');
		current['5.4.1'] = { ...RELEASES[1], pausedAt: '2026-12-14T00:00:00.000Z', pauseReason: 'another stall' };
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Unpause' }));
		});
		expect(await within(dialog).findByText(/5.4.1 was changed since this dialog opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('refuses a pause when the release was paused and unpaused since the dialog opened', async () => {
		granted.add('upgradePolicy:manage');
		current['5.4.2'] = { ...RELEASES[0], updatedAt: '2026-12-01T00:00:00.000Z' };
		listAnswer = async () => ({ data: [current['5.4.2'], RELEASES[1]] });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		current['5.4.2'] = { ...RELEASES[0], updatedAt: '2026-12-14T00:00:00.000Z' };
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
		});
		expect(await within(dialog).findByText(/5.4.2 was changed since this dialog opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('reports a change answered with something else as an unknown outcome', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: '<html></html>' });
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Unpause');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Unpause' }));
		});
		expect(await within(dialog).findByText(/answered the change to 5.4.1 with something unexpected/)).toBeTruthy();
	});
	it('refuses to send labels or flags someone else changed since the dialog opened', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Rollback safety');
		current['5.4.2'] = { ...RELEASES[0], rollback: { withinMinor: false, toPreviousMinor: null, notes: 'regression' } };
		fireEvent.change(within(dialog).getByLabelText('Rollback notes'), { target: { value: 'checked again' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(await within(dialog).findByText(/5.4.2 was changed since this dialog opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('refuses a labels edit it cannot keep apart, when a label holds a comma', async () => {
		granted.add('upgradePolicy:manage');
		listAnswer = async () => ({ data: [{ ...RELEASES[1], names: ['preview,stable'] }] });
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Labels and flags');
		fireEvent.change(within(dialog).getByLabelText(/Labels/), { target: { value: 'preview,stable, next' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		expect(await within(dialog).findByText(/holds a comma/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('reports a pause with stage rollback answered without its rollback as an unknown outcome', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		patch.mockResolvedValue({ data: { ...RELEASES[0], pausedAt: '2026-12-14T00:00:00.000Z' } });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause and start stage rollbacks' }));
		});
		expect(await within(dialog).findByText(/answered the change to 5.4.2 with something unexpected/)).toBeTruthy();
	});
	it('accepts a rollback change on a release whose stored rollback leaves fields out', async () => {
		granted.add('upgradePolicy:manage');
		listAnswer = async () => ({ data: [{ ...RELEASES[1], rollback: { withinMinor: true } }] });
		current['5.4.1'] = { ...RELEASES[1], rollback: { withinMinor: true } };
		patch.mockResolvedValue({ data: { ...RELEASES[1], rollback: { withinMinor: false } } });
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Rollback safety');
		fireEvent.change(within(dialog).getByLabelText('Rolling back within its minor'), { target: { value: 'unsafe' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.1', {
			rollback: { withinMinor: false, toPreviousMinor: null, notes: null },
		});
	});

	it('keeps every row of a long rollback result reachable', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		patch.mockResolvedValue({
			data: {
				...RELEASES[0],
				pausedAt: '2026-12-14T00:00:00.000Z',
				stageRollback: {
					rolledBack: [],
					notRolledBack: Array.from({ length: 30 }, (_, index) => ({
						clusterId: `clu-n${String(index).padStart(2, '0')}`,
						reason: 'It no longer runs 5.4.2.',
					})),
				},
			},
		});
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'bad build' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause and start stage rollbacks' }));
		});
		const done = await screen.findByRole('dialog', { name: '5.4.2 is paused' });
		expect(within(done).getByText('1–25 of 30')).toBeTruthy();
		expect(within(done).queryByText('clu-n29')).toBeNull();
		fireEvent.click(within(done).getByRole('button', { name: 'Next' }));
		expect(within(done).getByText('clu-n29')).toBeTruthy();
	});

	it('names every build a save takes a label from, a label it keeps included, as last read', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...RELEASES[0], names: ['stable'] } });
		listAnswer = async () => ({
			data: [{ ...RELEASES[0], names: ['stable', 'next', 'qa'] }, RELEASES[1], { id: '5.4.0', names: ['next'] }],
		});
		current['5.4.2'] = { ...RELEASES[0], names: ['stable', 'next', 'qa'] };
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Labels and flags');
		fireEvent.change(within(dialog).getByLabelText(/Labels/), { target: { value: 'stable, next' } });
		expect(within(dialog).getByText('Saving also changes, as the table was last read:')).toBeTruthy();
		expect(within(dialog).getByText('The label “next” moves off 5.4.0 and 5.4.1.')).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.2', { names: ['stable', 'next'] });
	});

	it('counts only a minimum that is true when it describes the floor a change leaves', async () => {
		granted.add('upgradePolicy:manage');
		listAnswer = async () => ({
			data: [{ ...RELEASES[0], minimum: 'false' }, { ...RELEASES[1], minimum: true }],
		});
		current['5.4.1'] = { ...RELEASES[1], minimum: true };
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Labels and flags');
		fireEvent.click(within(dialog).getByRole('switch', { name: /Minimum/ }));
		expect(within(dialog).getByText(/build a cluster may be created with or updated to is no longer set/)).toBeTruthy();
	});

	it('says a paused build cannot take stable even when no other build holds it', async () => {
		granted.add('upgradePolicy:manage');
		listAnswer = async () => ({ data: [{ ...RELEASES[0], names: [], stable: false }, RELEASES[1]] });
		renderPage();
		const dialog = await openFromRow('5.4.1', 'Labels and flags');
		fireEvent.change(within(dialog).getByLabelText(/Labels/), { target: { value: 'next, stable' } });
		expect(within(dialog).getByText(/A paused build cannot become the default for new clusters/)).toBeTruthy();
	});
});
