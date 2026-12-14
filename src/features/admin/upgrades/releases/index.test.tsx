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
let current: Record<string, unknown> = {};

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
	current = Object.fromEntries(RELEASES.map((release) => [release.id, release]));
	get.mockImplementation((url: string) => {
		if (url === '/Admin/HarperRelease/') { return listAnswer(); }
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
	fireEvent.click(within(await row(version)).getByRole('button', { name: action }));
	return screen.findByRole(action === 'Unpause' ? 'alertdialog' : 'dialog');
}

describe('ReleasesAdminPage', () => {
	it('says so where central manager does not serve the release table', async () => {
		listAnswer = () => Promise.reject(refusal(404, 'Not found'));
		renderPage();
		expect(await screen.findByText(/does not serve the release table yet/)).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('lists each release with its labels, rollback safety and pause', async () => {
		renderPage();
		const stable = await row('5.4.2');
		expect(within(stable).getByText('stable')).toBeTruthy();
		expect(within(stable).getByText('latest')).toBeTruthy();
		expect(within(stable).getByText('Within minor: safe')).toBeTruthy();
		expect(within(stable).getByText('To previous minor: unknown')).toBeTruthy();
		const paused = await row('5.4.1');
		expect(within(paused).getByText('replication stall')).toBeTruthy();
		expect(within(paused).getByText(/by sky@harperdb.io/)).toBeTruthy();
	});

	it('offers no change without upgradePolicy:manage', async () => {
		renderPage();
		await row('5.4.2');
		expect(screen.queryByRole('button', { name: /Add release/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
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

	it('pauses with a reason, offering no stage rollback without upgrade:run', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...RELEASES[0], pausedAt: '2026-12-14T00:00:00.000Z' } });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		expect(within(dialog).queryByRole('switch')).toBeNull();
		const pause = within(dialog).getByRole('button', { name: 'Pause' }) as HTMLButtonElement;
		expect(pause.disabled).toBe(true);
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'health gate failures' } });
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
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'bad build' } });
		fireEvent.click(within(dialog).getByRole('switch'));
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/HarperRelease/5.4.2', {
			paused: true,
			pauseReason: 'bad build',
			rollbackStages: true,
		});
		const done = await screen.findByRole('dialog', { name: '5.4.2 is paused' });
		expect(within(done).getByText('1 stage cluster rolling back.')).toBeTruthy();
		expect(within(done).getByText(/its production also finished on 5.4.2/)).toBeTruthy();
	});

	it('offers no stage rollback for a release that marks no rollback safe', async () => {
		granted = new Set(['upgrade:read', 'upgradePolicy:manage', 'upgrade:run']);
		listAnswer = async () => ({ data: [{ ...RELEASES[0], rollback: { withinMinor: null, toPreviousMinor: false } }] });
		renderPage();
		const dialog = await openFromRow('5.4.2', 'Pause');
		expect(within(dialog).queryByRole('switch')).toBeNull();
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
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'bad build' } });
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
		fireEvent.change(within(dialog).getByLabelText('Why'), { target: { value: 'bad build' } });
		fireEvent.click(within(dialog).getByRole('switch'));
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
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
});
