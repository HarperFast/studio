/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('@/config/apiClient', () => ({ apiClient: { get, post } }));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: <T,>(value: T) => value }));

import { MutedClusters } from './MutedClusters';

const MUTED_ROW = {
	clusterId: 'clu-9',
	clusterName: 'backup',
	organizationId: 'org-9',
	organizationName: 'Flow',
	muted: true,
	mutedBy: 'quiet-staff',
	mutedAt: '2026-12-14T10:00:00.000Z',
	reason: 'known disk issue',
};
const UNMUTED = {
	clusterId: 'clu-2',
	clusterName: 'prod-api',
	organizationId: 'org-1',
	organizationName: 'Smoke Industries',
	muted: false,
	mutedBy: null,
	mutedAt: null,
	reason: null,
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

let listed: unknown[];

beforeAll(() => {
	// Radix Dialog relies on DOM APIs jsdom doesn't implement.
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
	listed = [MUTED_ROW];
	get.mockReset();
	post.mockReset();
	get.mockImplementation(async (url: string) => {
		if (url === '/Admin/ClusterAgentMute/') { return { data: listed }; }
		if (url === '/Admin/ClusterAgentMute/clu-9') { return { data: MUTED_ROW }; }
		if (url === '/Admin/ClusterAgentMute/clu-2') { return { data: UNMUTED }; }
		if (url.startsWith('/Admin/ClusterMonitoringPolicy/?search=')) { return { data: [SEARCH_MATCH] }; }
		throw new Error(`unexpected GET ${url}`);
	});
	post.mockImplementation(async (_url: string, body: { clusterId: string; muted: boolean }) => ({
		data: { ...(body.clusterId === 'clu-9' ? MUTED_ROW : UNMUTED), ...body },
	}));
});
afterEach(cleanup);

function renderMuted(canWrite = true, strict = false) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const tree = (
		<QueryClientProvider client={client}>
			<MutedClusters canWrite={canWrite} />
		</QueryClientProvider>
	);
	render(strict ? <StrictMode>{tree}</StrictMode> : tree);
	return client;
}

// hidden: an open dialog marks the page behind it aria-hidden.
const section = () => screen.getByRole('region', { name: 'Muted clusters', hidden: true });

describe('MutedClusters', () => {
	it('lists each muted cluster with who muted it and why, and unmutes one', async () => {
		renderMuted();
		await within(section()).findByText('backup');
		expect(within(section()).getByText('quiet-staff')).toBeTruthy();
		expect(within(section()).getByText('known disk issue')).toBeTruthy();
		post.mockImplementationOnce(async () => {
			listed = [];
			return { data: { ...MUTED_ROW, muted: false, mutedBy: null, mutedAt: null, reason: null } };
		});
		await act(async () => {
			fireEvent.click(within(section()).getByRole('button', { name: 'Unmute the agent on backup' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/ClusterAgentMute/', { clusterId: 'clu-9', muted: false });
		expect(await within(section()).findByText('The agent is not muted on any cluster.')).toBeTruthy();
	});

	it('says so when the agent is muted nowhere', async () => {
		listed = [];
		renderMuted();
		expect(await within(section()).findByText('The agent is not muted on any cluster.')).toBeTruthy();
	});

	it('mutes a cluster found by search, with its reason trimmed, then closes', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: /Mute the agent on a cluster/ }));
		});
		const searchDialog = screen.getByRole('dialog');
		await act(async () => {
			fireEvent.change(within(searchDialog).getByLabelText('Cluster'), { target: { value: 'prod' } });
		});
		await act(async () => {
			fireEvent.click(await within(searchDialog).findByRole('button', { name: /prod-api/ }));
		});
		const dialog = screen.getByRole('dialog');
		expect(await within(dialog).findByText('The agent investigates it on its own.')).toBeTruthy();
		fireEvent.change(within(dialog).getByLabelText('Reason (optional)'), { target: { value: '  load test  ' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Mute the agent' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/ClusterAgentMute/', {
			clusterId: 'clu-2',
			muted: true,
			reason: 'load test',
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it("edits a muted cluster's reason, starting from the one on record", async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = (await within(dialog).findByLabelText('Reason (optional)')) as HTMLTextAreaElement;
		expect(reason.value).toBe('known disk issue');
		expect(within(dialog).getByText(/^Muted by quiet-staff on /)).toBeTruthy();
		fireEvent.change(reason, { target: { value: 'disk replaced, watching' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/ClusterAgentMute/', {
			clusterId: 'clu-9',
			muted: true,
			reason: 'disk replaced, watching',
		});
	});

	it('offers no save until the reason differs from the one on record', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = await within(dialog).findByLabelText('Reason (optional)');
		const save = () => within(dialog).getByRole('button', { name: 'Save reason' }) as HTMLButtonElement;
		expect(save().disabled).toBe(true);
		fireEvent.change(reason, { target: { value: ' known disk issue ' } });
		expect(save().disabled).toBe(true);
		fireEvent.change(reason, { target: { value: 'known disk issue, ticket 42' } });
		expect(save().disabled).toBe(false);
	});

	it('refuses to save over a mute someone else changed since the dialog opened', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = await within(dialog).findByLabelText('Reason (optional)');
		const unmutedElsewhere = { ...MUTED_ROW, muted: false, mutedBy: null, mutedAt: null, reason: null };
		const before = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) =>
			url === '/Admin/ClusterAgentMute/clu-9' ? { data: unmutedElsewhere } : before(url)
		);
		fireEvent.change(reason, { target: { value: 'still investigating' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		});
		expect(await within(dialog).findByText(/Someone changed this mute since you opened it/)).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
		expect(within(dialog).getByText('The agent investigates it on its own.')).toBeTruthy();
	});

	it('refuses to save over a reason someone else changed, though it stayed muted', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = await within(dialog).findByLabelText('Reason (optional)');
		const before = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) =>
			url === '/Admin/ClusterAgentMute/clu-9' ? { data: { ...MUTED_ROW, reason: 'ticket 42' } } : before(url)
		);
		fireEvent.change(reason, { target: { value: 'mine' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		});
		expect(await within(dialog).findByText(/Someone changed this mute since you opened it/)).toBeTruthy();
		expect((within(dialog).getByLabelText('Reason (optional)') as HTMLTextAreaElement).value).toBe('ticket 42');
		expect(post).not.toHaveBeenCalled();
	});

	it('does not save when the check before saving fails', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = await within(dialog).findByLabelText('Reason (optional)');
		const before = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) => {
			if (url === '/Admin/ClusterAgentMute/clu-9') { throw new Error('502'); }
			return before(url);
		});
		fireEvent.change(reason, { target: { value: 'mine' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		});
		expect(await within(dialog).findByText(/Could not check the mute before saving/)).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('does not save once the dialog is dismissed during the check', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = await within(dialog).findByLabelText('Reason (optional)');
		let answer: (value: unknown) => void = () => undefined;
		const before = get.getMockImplementation()!;
		get.mockImplementation((url: string) =>
			url === '/Admin/ClusterAgentMute/clu-9' ? new Promise((resolve) => (answer = resolve)) : before(url)
		);
		fireEvent.change(reason, { target: { value: 'mine' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		fireEvent.keyDown(dialog, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await act(async () => answer({ data: MUTED_ROW }));
		expect(post).not.toHaveBeenCalled();
	});

	it('shows a new mute in the list before the re-read answers', async () => {
		listed = [];
		renderMuted();
		await within(section()).findByText('The agent is not muted on any cluster.');
		await act(async () => {
			fireEvent.click(within(section()).getByRole('button', { name: /Mute the agent on a cluster/ }));
		});
		await act(async () => {
			fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Cluster'), { target: { value: 'prod' } });
		});
		await act(async () => {
			fireEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: /prod-api/ }));
		});
		const dialog = screen.getByRole('dialog');
		await within(dialog).findByText('The agent investigates it on its own.');
		const before = get.getMockImplementation()!;
		get.mockImplementation((url: string) =>
			url === '/Admin/ClusterAgentMute/' ? new Promise(() => undefined) : before(url)
		);
		post.mockResolvedValueOnce({
			data: { ...UNMUTED, muted: true, mutedBy: 'me', mutedAt: '2026-12-17T10:00:00.000Z', reason: null },
		});
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Mute the agent' }));
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(await within(section()).findByText('prod-api')).toBeTruthy();
	});

	it('refuses a save after a refetch shows a newer mute than the one being edited', async () => {
		const client = renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		const reason = await within(dialog).findByLabelText('Reason (optional)');
		fireEvent.change(reason, { target: { value: 'my draft' } });
		const before = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) =>
			url === '/Admin/ClusterAgentMute/clu-9' ? { data: { ...MUTED_ROW, reason: 'ticket 42' } } : before(url)
		);
		await act(() => client.refetchQueries({ queryKey: ['fabric-admin', 'agent-mute', 'cluster', 'clu-9'] }));
		expect(await within(dialog).findByText('Reason: ticket 42')).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		});
		expect(await within(dialog).findByText(/Someone changed this mute since you opened it/)).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('follows a refetch until the operator starts editing', async () => {
		const client = renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		await within(dialog).findByLabelText('Reason (optional)');
		const before = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) =>
			url === '/Admin/ClusterAgentMute/clu-9'
				? { data: { ...MUTED_ROW, muted: false, mutedBy: null, mutedAt: null, reason: null } }
				: before(url)
		);
		await act(() => client.refetchQueries({ queryKey: ['fabric-admin', 'agent-mute', 'cluster', 'clu-9'] }));
		expect(await within(dialog).findByRole('button', { name: 'Mute the agent' })).toBeTruthy();
		expect(within(dialog).queryByRole('button', { name: 'Unmute' })).toBeNull();
		expect((within(dialog).getByLabelText('Reason (optional)') as HTMLTextAreaElement).value).toBe('');
	});

	it('saves under Strict Mode, which runs effects twice in development', async () => {
		renderMuted(true, true);
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		fireEvent.change(await within(dialog).findByLabelText('Reason (optional)'), { target: { value: 'changed' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save reason' }));
		});
		await waitFor(() =>
			expect(post).toHaveBeenCalledWith('/Admin/ClusterAgentMute/', {
				clusterId: 'clu-9',
				muted: true,
				reason: 'changed',
			})
		);
	});

	it('leaves a list that never loaded unloaded after a mute', async () => {
		const before = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) => {
			if (url === '/Admin/ClusterAgentMute/') { throw new Error('502'); }
			return before(url);
		});
		renderMuted();
		await within(section()).findByText('Could not load the muted clusters.');
		await act(async () => {
			fireEvent.click(within(section()).getByRole('button', { name: /Mute the agent on a cluster/ }));
		});
		await act(async () => {
			fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Cluster'), { target: { value: 'prod' } });
		});
		await act(async () => {
			fireEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: /prod-api/ }));
		});
		const dialog = screen.getByRole('dialog');
		await within(dialog).findByText('The agent investigates it on its own.');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Mute the agent' }));
		});
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(within(section()).getByText('Could not load the muted clusters.')).toBeTruthy();
		expect(within(section()).queryByText('prod-api')).toBeNull();
	});

	it('unmutes from the dialog without sending a reason', async () => {
		renderMuted();
		await act(async () => {
			fireEvent.click(await within(section()).findByRole('button', { name: 'Edit the mute on backup' }));
		});
		const dialog = screen.getByRole('dialog');
		await within(dialog).findByLabelText('Reason (optional)');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Unmute' }));
		});
		expect(post).toHaveBeenCalledWith('/Admin/ClusterAgentMute/', { clusterId: 'clu-9', muted: false });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('is read-only without agent:run', async () => {
		renderMuted(false);
		await within(section()).findByText('backup');
		expect(within(section()).queryByRole('button')).toBeNull();
	});
});
