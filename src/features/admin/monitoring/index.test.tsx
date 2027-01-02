/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, patch, post, navigate } = vi.hoisted(() => ({
	get: vi.fn(),
	patch: vi.fn(),
	post: vi.fn(),
	navigate: vi.fn(),
}));
let granted = new Set<string>();
let search: { muteCluster?: string } = {};
let canRestart = false;
const restartChecks: Array<string | undefined> = [];

vi.mock('@/config/apiClient', () => ({ apiClient: { get, patch, post } }));
vi.mock('@tanstack/react-router', () => ({ useSearch: () => search, useNavigate: () => navigate }));
vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: (permission: string) => granted.has(permission) }));
vi.mock('@/hooks/usePermissions', () => ({
	useContainerOpsPermission: (organizationId?: string) => {
		restartChecks.push(organizationId);
		return canRestart;
	},
}));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: <T,>(value: T) => value }));

import { MonitoringPolicyAdminIndex } from './index';

const NOTIFY_ROW = {
	clusterId: 'clu-1',
	clusterName: 'perf-smoke',
	organizationId: 'org-1',
	organizationName: 'Smoke Industries',
	monitoringPolicy: 'notify',
	reason: 'load tests page the on-call',
	setBy: 'smoke-staff',
	setAt: '2026-10-20T14:15:25.884Z',
	history: [
		{ monitoringPolicy: 'page', reason: 'back to paging', setBy: 'a', setAt: '2026-10-19T10:00:00.000Z' },
		{
			monitoringPolicy: 'notify',
			reason: 'load tests page the on-call',
			setBy: 'smoke-staff',
			setAt: '2026-10-20T14:15:25.884Z',
		},
	],
	checkProjection: { setAt: null, finishedAt: '2026-10-20T14:15:25.896Z', errors: [], skipped: 'local' },
};
const MUTED_ROW = {
	clusterId: 'clu-9',
	clusterName: 'backup',
	organizationId: 'org-9',
	organizationName: 'Flow',
	muted: true,
	mutedBy: 'quiet-staff',
	mutedAt: '2026-12-14T10:00:00.000Z',
};
const UNMUTED = {
	clusterId: 'clu-2',
	clusterName: 'prod-api',
	organizationId: 'org-1',
	organizationName: 'Smoke Industries',
	muted: false,
	mutedBy: null,
	mutedAt: null,
};
const SEARCH_MATCH = {
	clusterId: 'clu-2',
	clusterName: 'prod-api',
	clusterStatus: 'RUNNING',
	organizationId: 'org-1',
	organizationName: 'Smoke Industries',
	monitoringPolicy: 'page',
	reason: null,
	setBy: null,
	setAt: null,
};

beforeAll(() => {
	// Radix Dialog and RadioGroup rely on DOM APIs jsdom doesn't implement.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});

beforeEach(() => {
	granted = new Set(['cluster:read', 'monitoringPolicy:write']);
	canRestart = false;
	restartChecks.length = 0;
	search = {};
	get.mockReset();
	patch.mockReset();
	post.mockReset();
	navigate.mockReset();
	get.mockImplementation(async (url: string) => {
		if (url.includes('monitoringPolicy=notify')) { return { data: [NOTIFY_ROW] }; }
		if (url === '/Admin/ClusterAlertMute/') { return { data: [MUTED_ROW] }; }
		if (url === '/Admin/ClusterAlertMute/clu-2') { return { data: UNMUTED } as const; }
		if (url.includes('search=')) { return { data: [SEARCH_MATCH] }; }
		throw new Error(`unexpected GET ${url}`);
	});
	patch.mockResolvedValue({
		data: {
			clusterId: 'clu-2',
			monitoringPolicy: 'notify',
			apply: 'none',
			instanceIds: ['ins-1', 'ins-2'],
			projectionErrors: [],
			restart: null,
			applyError: null,
		},
	});
});
afterEach(cleanup);

function renderPage() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={queryClient}>
			<MonitoringPolicyAdminIndex />
		</QueryClientProvider>,
	);
}

async function pickClusterFromSearch() {
	await act(async () => {
		fireEvent.click(await screen.findByRole('button', { name: /Set policy/ }));
	});
	await act(async () => {
		fireEvent.change(screen.getByLabelText('Cluster'), { target: { value: ' prod ' } });
	});
	await act(async () => {
		fireEvent.click(await screen.findByRole('button', { name: /prod-api/ }));
	});
}

describe('MonitoringPolicyAdminIndex', () => {
	it('lists the notify clusters with whether their checks took the change', async () => {
		renderPage();
		expect(await screen.findByText('perf-smoke')).toBeTruthy();
		expect(screen.getByText('load tests page the on-call')).toBeTruthy();
		expect(screen.getByText('Not stamped')).toBeTruthy();
		expect(get).toHaveBeenCalledWith('/Admin/ClusterMonitoringPolicy/?monitoringPolicy=notify');
	});

	it('shows history newest first', async () => {
		renderPage();
		await act(async () => {
			fireEvent.click(await screen.findByRole('button', { name: 'History' }));
		});
		const dialog = screen.getByRole('dialog');
		const reasons = within(dialog).getAllByText(/back to paging|load tests page the on-call/).map((node) =>
			node.textContent
		);
		expect(reasons).toEqual(['load tests page the on-call', 'back to paging']);
	});

	it('is read-only without monitoringPolicy:write', async () => {
		granted = new Set(['cluster:read']);
		renderPage();
		await screen.findByText('perf-smoke');
		expect(screen.queryByRole('button', { name: /Set policy/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
		expect(screen.getByRole('button', { name: 'History' })).toBeTruthy();
	});

	it('searches with a trimmed term, then sets the policy with a required reason', async () => {
		renderPage();
		await pickClusterFromSearch();
		expect(get).toHaveBeenCalledWith('/Admin/ClusterMonitoringPolicy/?search=prod');

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Set to notify' }));
		});
		expect(screen.getByText(/Give a reason/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();

		await act(async () => {
			fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  perf cluster  ' } });
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Set to notify' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/ClusterMonitoringPolicy/clu-2', {
			monitoringPolicy: 'notify',
			reason: 'perf cluster',
			apply: 'none',
		});
		expect(await screen.findByText(/on 2 instances/)).toBeTruthy();
	});

	it('offers the rolling restart only to an account that may restart the cluster', async () => {
		renderPage();
		await pickClusterFromSearch();
		expect(screen.getByRole('radio', { name: /Rolling restart now/ }).hasAttribute('disabled')).toBe(true);
		expect(screen.getByText('Needs instance:update.')).toBeTruthy();
		expect(new Set(restartChecks)).toEqual(new Set(['org-1']));
	});

	it('sends apply: rolling and reports a restart the server refused', async () => {
		canRestart = true;
		patch.mockResolvedValue({
			data: {
				clusterId: 'clu-2',
				monitoringPolicy: 'notify',
				apply: 'rolling',
				instanceIds: ['ins-1'],
				projectionErrors: [],
				restart: null,
				applyError: 'Cluster is already RESTARTING',
			},
		});
		renderPage();
		await pickClusterFromSearch();
		await act(async () => {
			fireEvent.click(screen.getByRole('radio', { name: /Rolling restart now/ }));
			fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'chaos run' } });
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Set to notify' }));
		});
		expect(patch.mock.calls[0][1]).toMatchObject({ apply: 'rolling' });
		expect(await screen.findByText(/Restart did not start: Cluster is already RESTARTING/)).toBeTruthy();
	});

	it('changing a listed cluster skips the search and defaults to the other policy', async () => {
		renderPage();
		await act(async () => {
			fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
		});
		expect(screen.queryByLabelText('Cluster')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Change cluster' })).toBeNull();
		await act(async () => {
			fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'load test over' } });
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Set to page' }));
		});
		await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
		expect(patch.mock.calls[0]).toEqual([
			'/Admin/ClusterMonitoringPolicy/clu-1',
			{ monitoringPolicy: 'page', reason: 'load test over', apply: 'none' },
		]);
	});

	it('never claims every cluster pages when the list could not be read', async () => {
		get.mockRejectedValue(new Error('503'));
		renderPage();
		expect(await screen.findByText('Could not load the clusters on notify.')).toBeTruthy();
		expect(screen.queryByText(/every cluster pages/)).toBeNull();
	});

	it('keeps the dialog open while a save is in flight, so its outcome is shown', async () => {
		let answer: (value: unknown) => void = () => {};
		patch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		renderPage();
		await pickClusterFromSearch();
		await act(async () => {
			fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'chaos run' } });
		});
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Set to notify' }));
		});
		// TanStack flips isPending on a later tick, not inside the click.
		await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true));
		expect(screen.getByRole('button', { name: 'Change cluster' }).hasAttribute('disabled')).toBe(true);
		expect(screen.getByRole('button', { name: /Set policy/, hidden: true }).hasAttribute('disabled')).toBe(true);
		await act(async () => {
			fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		});
		expect(screen.getByRole('dialog')).toBeTruthy();

		await act(async () => {
			answer({
				data: {
					clusterId: 'clu-2',
					monitoringPolicy: 'notify',
					apply: 'rolling',
					instanceIds: ['ins-1'],
					projectionErrors: [{ target: 'instance:ins-2', error: null }],
					restart: { status: 'RESTARTING' },
					applyError: null,
				},
			});
		});
		expect(await screen.findByText('Rolling restart started.')).toBeTruthy();
		expect(screen.getByText(/instance:ins-2 \(failed\)/)).toBeTruthy();
	});
});

describe('MonitoringPolicyAdminIndex — muted usage alerts', () => {
	// hidden: an open dialog marks the page behind it aria-hidden.
	const section = () => screen.getByRole('region', { name: 'Muted usage alerts', hidden: true });

	it('lists the muted clusters with who muted them, and unmutes one', async () => {
		post.mockResolvedValue({ data: { ...MUTED_ROW, muted: false, mutedBy: null, mutedAt: null } });
		renderPage();
		await within(section()).findByText('backup');
		expect(within(section()).getByText('quiet-staff')).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(section()).getByRole('button', { name: 'Unmute' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/ClusterAlertMute/', { clusterId: 'clu-9', muted: false });
	});

	it("opens on the Slack button's cluster, mutes it, and clears the link on close", async () => {
		search = { muteCluster: 'clu-2' };
		const muted = { ...UNMUTED, muted: true, mutedBy: 'me', mutedAt: '2026-12-14T11:00:00.000Z' };
		const listOnly = get.getMockImplementation()!;
		post.mockImplementation(async () => {
			get.mockImplementation(async (url: string) =>
				url === '/Admin/ClusterAlertMute/clu-2' ? { data: muted } : listOnly(url)
			);
			return { data: muted };
		});
		renderPage();
		const dialog = await screen.findByRole('dialog');
		expect(await within(dialog).findByText('Its usage alerts post to Slack.')).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Mute usage alerts' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/ClusterAlertMute/', { clusterId: 'clu-2', muted: true });
		expect(await within(dialog).findByText(/^Muted by me on /)).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog).getByText('Close', { selector: 'button' }));
		});
		expect(navigate).toHaveBeenCalledWith({ to: '.', search: {}, replace: true });
	});

	it('shows the state the server last reported after a mute, not the mute response', async () => {
		search = { muteCluster: 'clu-2' };
		post.mockResolvedValue({ data: { ...UNMUTED, muted: true, mutedBy: 'me', mutedAt: '2026-12-14T11:00:00.000Z' } });
		renderPage();
		const dialog = await screen.findByRole('dialog');
		await within(dialog).findByText('Its usage alerts post to Slack.');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Mute usage alerts' }));
		});
		await waitFor(() =>
			expect(get.mock.calls.filter(([url]) => url === '/Admin/ClusterAlertMute/clu-2').length).toBe(2)
		);
		expect(await within(dialog).findByText('Its usage alerts post to Slack.')).toBeTruthy();
		expect(within(dialog).getByRole('button', { name: 'Mute usage alerts' })).toBeTruthy();
	});

	it('keeps the last state on screen when the refetch after a mute fails, and says so', async () => {
		search = { muteCluster: 'clu-2' };
		const listOnly = get.getMockImplementation()!;
		post.mockImplementation(async () => {
			get.mockImplementation(async (url: string) => {
				if (url === '/Admin/ClusterAlertMute/clu-2') { throw new Error('502'); }
				return listOnly(url);
			});
			return { data: { ...UNMUTED, muted: true, mutedBy: 'me', mutedAt: '2026-12-14T11:00:00.000Z' } };
		});
		renderPage();
		const dialog = await screen.findByRole('dialog');
		await within(dialog).findByText('Its usage alerts post to Slack.');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Mute usage alerts' }));
		});
		expect(await within(dialog).findByText(/Could not refresh it/)).toBeTruthy();
		expect(within(dialog).getByText('Its usage alerts post to Slack.')).toBeTruthy();
	});

	it("closing the link's dialog does not reopen one opened by hand", async () => {
		const view = renderPage();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: /Mute a cluster/ }));
		});
		search = { muteCluster: 'clu-2' };
		view.rerender(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<MonitoringPolicyAdminIndex />
			</QueryClientProvider>,
		);
		const dialog = await screen.findByRole('dialog');
		await within(dialog).findByText('Its usage alerts post to Slack.');
		navigate.mockImplementation(() => {
			search = {};
		});
		await act(async () => {
			fireEvent.click(within(dialog).getByText('Close', { selector: 'button' }));
		});
		view.rerender(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<MonitoringPolicyAdminIndex />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it("leaving the link's dialog by Back does not reveal one opened by hand", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const page = () => (
			<QueryClientProvider client={client}>
				<MonitoringPolicyAdminIndex />
			</QueryClientProvider>
		);
		const view = render(page());
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: /Mute a cluster/ }));
		});
		search = { muteCluster: 'clu-2' };
		view.rerender(page());
		await within(await screen.findByRole('dialog')).findByText('Its usage alerts post to Slack.');
		search = {};
		view.rerender(page());
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('keeps the loaded list on screen when a refresh fails', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<MonitoringPolicyAdminIndex />
			</QueryClientProvider>,
		);
		await within(section()).findByText('backup');
		const listOnly = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) => {
			if (url === '/Admin/ClusterAlertMute/') { throw new Error('502'); }
			return listOnly(url);
		});
		await act(async () => {
			await client.refetchQueries({ queryKey: ['fabric-admin', 'alert-mute', 'muted'] });
		});
		expect(await within(section()).findByText(/Could not refresh/)).toBeTruthy();
		expect(within(section()).getByText('backup')).toBeTruthy();
	});

	it('shows read-only staff the state with no way to change it', async () => {
		granted = new Set(['cluster:read']);
		search = { muteCluster: 'clu-2' };
		renderPage();
		const dialog = await screen.findByRole('dialog');
		await within(dialog).findByText('Its usage alerts post to Slack.');
		expect(within(dialog).queryByRole('button', { name: 'Mute usage alerts' })).toBeNull();
		expect(within(section()).queryByRole('button', { name: /Mute a cluster/, hidden: true })).toBeNull();
	});
});
