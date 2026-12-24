/** @vitest-environment jsdom */
/**
 * Where Harper can't stream the archive, the download modal's job is to be honest about size:
 * `package_component` returns the whole archive as base64 in JSON, and past a few hundred MB
 * decoding it kills the tab with a generic Chrome error and no explanation
 * (HarperFast/studio#1591). These tests cover the up-front size, the warning that fires for a
 * #1591-sized application, the two failure paths that used to leave the "Packaging..."
 * toast spinning forever, and which transport carries the archive (HarperFast/studio#1618).
 */
import { authStore } from '@/features/auth/store/authStore';
import { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import { EditorViewContext, EditorViewContextValue } from '@/features/instance/applications/context/EditorViewContext';
import { FileEntry } from '@/features/instance/applications/context/fileEntry';
import type { Instance } from '@/integrations/api/api.patch';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	post: vi.fn(),
	fetch: vi.fn<typeof fetch>(),
	packaged: vi.fn(),
	readCluster: vi.fn(),
	triggerBlobDownload: vi.fn(),
	setWatchedValue: vi.fn(),
	toast: {
		loading: vi.fn((_title: string, _options: { action: { onClick: (event: Event) => void } }) => 'toast-1'),
		success: vi.fn(),
		error: vi.fn(),
		warning: vi.fn(),
		info: vi.fn(),
	},
}));

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({
		entityId: page.entityId,
		entityType: page.entityId.startsWith('clu-') ? 'cluster' : 'instance',
		instanceClient: { post: mocks.post, defaults: { baseURL: page.url } },
	}),
}));
vi.mock('@/integrations/api/sse/resolveInstanceConnection', () => ({
	resolveInstanceConnection: () => ({ url: DIRECT_URL, headers: {}, credentials: 'include', mode: 'direct' }),
}));
vi.mock('@/config/apiClient', () => ({ apiClient: { get: mocks.readCluster } }));
vi.mock('@/lib/download', () => ({ triggerBlobDownload: mocks.triggerBlobDownload }));
vi.mock('@/lib/events/watcher', () => ({
	useWatchedValue: () => ({ value: true, trigger: undefined }),
	setWatchedValue: mocks.setWatchedValue,
}));
vi.mock('@/lib/attemptToRestoreFocus', () => ({ attemptToRestoreFocus: () => {} }));
vi.mock('sonner', () => ({ toast: mocks.toast }));

import { DownloadApplicationModal } from './DownloadApplicationModal';

function file(name: string, size?: number): FileEntry {
	return { name, path: `my-app/${name}`, project: 'my-app', size } as FileEntry;
}

const DIRECT_URL = 'https://instance-1.example.com:9925/';
const PROXY_URL = 'https://central.example.com/HDBInstance/instance-1/operation';
let page: {
	entityId: 'instance-1' | 'clu-1';
	url: string;
	harperVersion?: string;
	members?: Instance[];
	stale?: 'version' | 'members';
};

let queryClient: QueryClient;

function mount(files: FileEntry[]) {
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});
	const readAt = (read: typeof page.stale) => ({ updatedAt: page.stale === read ? 1 : Date.now() });
	if (page.harperVersion) {
		queryClient.setQueryData(['registration_info', page.entityId], { version: page.harperVersion }, readAt('version'));
	}
	if (page.members) {
		queryClient.setQueryData([page.entityId], { id: page.entityId, instances: page.members }, readAt('members'));
	}
	const root: DirectoryEntry = { name: 'my-app', path: 'my-app', project: 'my-app', entries: files };
	const openedEntry: FileEntry = {
		name: 'index.js',
		path: 'my-app/index.js',
		project: 'my-app',
	};
	const value = {
		rootEntries: [root],
		reloadRootEntries: () => Promise.resolve({ name: '', entries: [] }),
		entryExists: () => false,
		openedEntry,
		setOpenedEntry: () => {},
		restrictPackageModification: false,
		openedEntryContents: undefined,
		setOpenedEntryContents: () => {},
		openedEntryReadFailed: false,
		canReadFiles: true,
		focusedItem: undefined,
		setFocusedItem: () => {},
		expandedItems: [],
		setExpandedItems: () => {},
		selectedItems: [],
		setSelectedItems: () => {},
		saveFile: () => {},
		writeFile: () => Promise.resolve(),
		isSavingFile: false,
		isSavingAnyFile: false,
	} as unknown as EditorViewContextValue;
	return render(
		<QueryClientProvider client={queryClient}>
			<EditorViewContext.Provider value={value}>
				<DownloadApplicationModal />
			</EditorViewContext.Provider>
		</QueryClientProvider>,
	);
}

function cancelFromToast() {
	const click = new Event('click', { cancelable: true });
	mocks.toast.loading.mock.lastCall![1].action.onClick(click);
	expect(click.defaultPrevented).toBe(true);
}

const untilStopped = (signal: AbortSignal | null | undefined) =>
	new Promise<never>((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));

function clickDownload() {
	fireEvent.click(screen.getByRole('button', { name: /Download/ }));
}

beforeEach(() => {
	page = { entityId: 'instance-1', url: PROXY_URL };
	vi.stubGlobal('fetch', mocks.fetch);
	vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(true);
	mocks.packaged.mockReturnValue(new Promise(() => {}));
	mocks.fetch.mockReturnValue(new Promise(() => {}));
	mocks.readCluster.mockReturnValue(new Promise(() => {}));
	mocks.post.mockImplementation(async (_url: string, body: { operation: string }) => {
		if (body.operation === 'package_component') {
			return { data: await mocks.packaged(body) };
		}
		return new Promise(() => {});
	});
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe('DownloadApplicationModal size warning', () => {
	it('states the package size up front, before anything is packaged', () => {
		mount([file('index.js', 2_000_000), file('README.md', 1_000_000)]);

		expect(screen.getByText(/About 3 MB across 2 files/)).toBeTruthy();
		expect(mocks.packaged).not.toHaveBeenCalled();
	});

	// An instance that sends no size makes the sum a floor, not a total — hedge the wording
	// rather than stating a number we can't stand behind.
	it('hedges to "At least" when a file carries no size', () => {
		mount([file('index.js', 2_000_000), file('mystery.bin')]);

		expect(screen.getByText(/At least 2 MB across 2 files/)).toBeTruthy();
		expect(screen.queryByText(/About 2 MB/)).toBeNull();
	});

	// The regression kriszyp caught: an older instance reporting no sizes at all measures to
	// { bytes: 0, exact: false }, which a bare threshold comparison reads as safe — so an
	// 800 MB application would reach the same tab crash #1591 reports, with no warning.
	it('warns when the instance reports no sizes, instead of reading zero as safe', () => {
		mount([file('a.js'), file('b.js'), file('assets.bin')]);

		expect(screen.getByText('This download’s size is unknown')).toBeTruthy();
		expect(screen.getByRole('button', { name: /Download anyway/ })).toBeTruthy();
	});

	it('never quotes "0 B" for an unmeasured application', () => {
		mount([file('a.js'), file('b.js'), file('assets.bin')]);

		expect(screen.queryByText(/0 B/)).toBeNull();
		// The file count is real even when the sizes aren't, so it still gets reported.
		expect(screen.getByText(/3 files of unreported size/)).toBeTruthy();
	});

	it('says "file" rather than "files" for a single-file application', () => {
		mount([file('index.js', 2_000_000)]);

		expect(screen.getByText(/across 1 file\./)).toBeTruthy();
	});

	it('stays quiet for an ordinary application', () => {
		mount([file('index.js', 2_000_000)]);

		expect(screen.queryByText('This is a large download')).toBeNull();
		expect(screen.getByRole('button', { name: /Download$/ })).toBeTruthy();
	});

	it('warns and relabels the button for a #1591-sized application', () => {
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		expect(screen.getByRole('button', { name: /Download anyway/ })).toBeTruthy();
	});

	// node_modules is absent from the get_components tree, so the measured total is only a
	// floor once the user opts into including it — warn rather than quote a number we know is low.
	it('warns once node modules are included, even for a small application', () => {
		mount([file('index.js', 1_000)]);
		expect(screen.queryByText('This is a large download')).toBeNull();

		fireEvent.click(screen.getByRole('checkbox'));

		expect(screen.getByText('This is a large download')).toBeTruthy();
		expect(screen.getByText(/plus node modules/)).toBeTruthy();
	});

	it('cancels the request from the toast', async () => {
		mocks.post.mockImplementation((_url, _body, { signal }) => untilStopped(signal));
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(screen.getByRole('button', { name: /Downloading/ })).toBeTruthy());

		cancelFromToast();

		await waitFor(() => expect(mocks.toast.info).toHaveBeenCalledWith('Download cancelled.', { id: 'toast-1' }));
		await waitFor(() =>
			expect(screen.getByRole<HTMLButtonElement>('button', { name: /Download$/ }).disabled).toBe(false)
		);
	});

	it('packages once for two clicks in a row', async () => {
		mount([file('index.js', 1_000)]);
		clickDownload();
		clickDownload();

		await waitFor(() => expect(screen.getByRole('button', { name: /Downloading/ })).toBeTruthy());
		expect(mocks.packaged).toHaveBeenCalledOnce();
	});

	it('downloads with the size known but does not block the request', async () => {
		mount([file('assets.bin', 800_000_000)]);

		clickDownload();

		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledTimes(1));
		expect(mocks.packaged.mock.calls[0][0]).toMatchObject({ project: 'my-app', skip_node_modules: true });
	});
});

describe('DownloadApplicationModal failure reporting', () => {
	it('resolves the loading toast into an error when packaging fails', async () => {
		mocks.packaged.mockRejectedValue(new Error('ERR_STRING_TOO_LONG'));
		mount([file('index.js', 1_000)]);

		clickDownload();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				expect.stringContaining('ERR_STRING_TOO_LONG'),
				{ id: 'toast-1' },
			)
		);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it("reports a failure once, in Harper's words", async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.packaged.mockRejectedValue(
			Object.assign(new Error('Request failed with status code 404'), {
				response: { status: 404, data: { error: 'Project not found' } },
			}),
		);
		mount([file('index.js', 1_000)]);

		clickDownload();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith('Could not download my-app: Project not found', { id: 'toast-1' })
		);
		expect(mocks.toast.error).toHaveBeenCalledOnce();
		expect(logged).toHaveBeenCalledOnce();
	});

	it('reports a decode failure instead of letting it escape into react-query', async () => {
		mocks.packaged.mockResolvedValue({ payload: 'whatever' });
		const atobSpy = vi.spyOn(globalThis, 'atob').mockImplementation(() => {
			throw new RangeError('Invalid string length');
		});
		mount([file('index.js', 1_000)]);

		clickDownload();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('too large'), { id: 'toast-1' })
		);
		expect(atobSpy).toHaveBeenCalled();
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it('decodes a real payload and saves it as a .tar.gz', async () => {
		mocks.packaged.mockResolvedValue({ payload: btoa('gzip-bytes') });
		mount([file('index.js', 1_000)]);

		clickDownload();

		await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Download ready!', { id: 'toast-1' }));
		expect(mocks.triggerBlobDownload).toHaveBeenCalledOnce();
		const [blob, name] = mocks.triggerBlobDownload.mock.calls[0] as [Blob, string];
		expect(blob.size).toBe('gzip-bytes'.length);
		expect(name).toBe('my-app.tar.gz');
	});
});

const GZIP_BYTES = new Uint8Array([0x1f, 0x8b, 1, 2]);
const archiveAnswer = () => new Response(GZIP_BYTES, { headers: { 'content-type': 'application/gzip' } });
const member = (version: string, rest: Partial<Instance> = {}) =>
	({ status: 'RUNNING', version, reportedVersion: version, ...rest }) as Instance;
const HUGE = 800_000_000;

describe('DownloadApplicationModal on a direct connection', () => {
	beforeEach(() => {
		page = { entityId: 'instance-1', url: DIRECT_URL, harperVersion: '5.4.2' };
	});

	it('streams the archive and saves it, with no memory warning even for a #1591-sized application', async () => {
		mocks.fetch.mockResolvedValue(archiveAnswer());
		mount([file('assets.bin', HUGE)]);

		expect(screen.queryByRole('alert')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Download ready!', { id: 'toast-1' }));
		const [blob, name] = mocks.triggerBlobDownload.mock.calls[0] as [Blob, string];
		expect(new Uint8Array(await blob.arrayBuffer())).toEqual(GZIP_BYTES);
		expect(name).toBe('my-app.tar.gz');
		expect(JSON.parse(String(mocks.fetch.mock.calls[0][1]?.body))).toMatchObject({
			project: 'my-app',
			skip_node_modules: true,
			stream: true,
		});
		expect(mocks.packaged).not.toHaveBeenCalled();
	});

	it('names the browsers that still hold a streamed archive in memory, once it is far larger', () => {
		mount([file('assets.bin', 1_000_000_001)]);

		expect(screen.getByRole('alert').textContent).toContain('Safari and private windows');
	});

	it('saves the archive though the modal has gone by the time it arrives', async () => {
		let answer!: (response: Response) => void;
		mocks.fetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { unmount } = mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());

		unmount();
		answer(archiveAnswer());

		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalledOnce());
	});

	it('saves nothing once whoever asked for it has signed out', async () => {
		let answer!: (response: Response) => void;
		mocks.fetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());

		authStore.signOutLocally('instance-1');
		answer(archiveAnswer());

		await waitFor(() =>
			expect(mocks.toast.info).toHaveBeenCalledWith('Download cancelled: this connection was signed out.', {
				id: 'toast-1',
			})
		);
		expect(mocks.triggerBlobDownload).not.toHaveBeenCalled();
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it.each([
		['this tab', () => authStore.signOutLocally('instance-1')],
		['another tab', () => {
			localStorage.setItem('Studio:ExplorerAuthEpoch', '{"instance-1":1}');
			window.dispatchEvent(new StorageEvent('storage', { key: 'Studio:ExplorerAuthEpoch' }));
		}],
	])('stops a running download at once when %s signs out', async (_where, signOut) => {
		mocks.fetch.mockImplementation((_url, init) => untilStopped(init?.signal));
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());

		signOut();

		await waitFor(() =>
			expect(mocks.toast.info).toHaveBeenCalledWith('Download cancelled: this connection was signed out.', {
				id: 'toast-1',
			})
		);
		expect(mocks.toast.error).not.toHaveBeenCalled();
	});

	it('packages over the page’s own client when another tab ends the direct connection first', async () => {
		mount([file('index.js', 1_000)]);
		vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(false);
		clickDownload();

		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledOnce());
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	it('warns before packaging a large application when another tab ends the direct connection first', async () => {
		mount([file('assets.bin', 800_000_000)]);
		expect(screen.queryByText('This is a large download')).toBeNull();
		vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(false);
		clickDownload();

		expect(screen.getByText('This is a large download')).toBeTruthy();
		expect(mocks.packaged).not.toHaveBeenCalled();
		expect(mocks.fetch).not.toHaveBeenCalled();

		clickDownload();
		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledOnce());
	});

	it('replaces the Safari warning with the one for every browser when another tab ends the direct connection', () => {
		mount([file('assets.bin', 1_000_000_001)]);
		expect(screen.getByRole('alert').textContent).toContain('Safari and private windows');
		vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(false);
		clickDownload();

		expect(screen.getByRole('alert').textContent).toContain('Studio has to hold the whole archive');
		expect(mocks.packaged).not.toHaveBeenCalled();
	});

	it('stops an archive that stalled partway when cancelled, and can download again', async () => {
		mocks.fetch.mockImplementationOnce(async (_url, init) => {
			const stalled = new ReadableStream({
				start: (controller) => {
					controller.enqueue(GZIP_BYTES);
					init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason));
				},
			});
			return new Response(stalled, { headers: { 'content-type': 'application/gzip' } });
		});
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() =>
			expect(screen.getByRole<HTMLButtonElement>('button', { name: /Downloading/ }).disabled).toBe(true)
		);

		cancelFromToast();

		await waitFor(() => expect(mocks.toast.info).toHaveBeenCalledWith('Download cancelled.', { id: 'toast-1' }));
		expect(mocks.toast.error).not.toHaveBeenCalled();

		mocks.fetch.mockResolvedValue(archiveAnswer());
		await waitFor(() =>
			expect(screen.getByRole<HTMLButtonElement>('button', { name: /Download$/ }).disabled).toBe(false)
		);
		clickDownload();
		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalledOnce());
	});

	it('keeps no copy of the archive once it is saved', async () => {
		mocks.fetch.mockResolvedValue(archiveAnswer());
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalledOnce());

		await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]), { timeout: 3_000 });
	});

	it('runs no timer in a loop while a download outlives its page', async () => {
		const { unmount } = mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
		unmount();
		const timers = vi.spyOn(globalThis, 'setTimeout');

		await new Promise((resolve) => setTimeout(resolve, 100));

		expect(timers.mock.calls.length).toBeLessThan(5);
	});

	it('saves nothing once another tab has signed out of the instance', async () => {
		let answer!: (response: Response) => void;
		mocks.fetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());

		localStorage.setItem('Studio:ExplorerAuthEpoch', '{"instance-1":1}');
		answer(archiveAnswer());

		await waitFor(() =>
			expect(mocks.toast.info).toHaveBeenCalledWith('Download cancelled: this connection was signed out.', {
				id: 'toast-1',
			})
		);
		expect(mocks.triggerBlobDownload).not.toHaveBeenCalled();
	});

	it('reports no failure once whoever asked for it has signed out', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let answer!: (response: Response) => void;
		mocks.fetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		mount([file('index.js', 1_000)]);
		clickDownload();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());

		authStore.signOutLocally('instance-1');
		answer(new Response('{"error":"Must login"}', { status: 401 }));

		await waitFor(() =>
			expect(mocks.toast.info).toHaveBeenCalledWith('Download cancelled: this connection was signed out.', {
				id: 'toast-1',
			})
		);
		expect(mocks.toast.error).not.toHaveBeenCalled();
		expect(logged).not.toHaveBeenCalled();
	});

	it("reports a failure once, in Harper's words", async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.fetch.mockResolvedValue(new Response('{"error":"Project not found"}', { status: 404 }));
		mount([file('index.js', 1_000)]);

		clickDownload();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith('Could not download my-app: Project not found', { id: 'toast-1' })
		);
		expect(mocks.toast.error).toHaveBeenCalledOnce();
		expect(logged).toHaveBeenCalledOnce();
	});

	it.each([
		['is too old', '5.2.2'],
		['is not known yet', undefined],
	])('warns, and still downloads, when the version %s', async (_what, harperVersion) => {
		page.harperVersion = harperVersion;
		mount([file('assets.bin', HUGE)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Download anyway/ }));

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
	});

	it.each<[string, Instance[] | undefined, boolean]>([
		['every instance can stream', [member('5.4.2'), member('5.2.3')], false],
		['one cannot', [member('5.4.2'), member('5.2.2')], true],
		['one is still being upgraded', [member('5.4.2'), member('5.4.2', { reportedVersion: null })], true],
		['its instances are not known yet', undefined, true],
	])('at a cluster address, when %s, warns: %s', (_what, members, warned) => {
		page = { entityId: 'clu-1', url: DIRECT_URL, harperVersion: '5.4.2', members };
		mount([file('assets.bin', HUGE)]);

		expect(screen.queryByText('This is a large download') !== null).toBe(warned);
	});

	it.each(['version', 'members'] as const)('warns once a later read of the %s is refused', async (stale) => {
		page = { entityId: 'clu-1', url: DIRECT_URL, harperVersion: '5.4.2', members: [member('5.4.2')], stale };
		const refusal = Object.assign(new Error('refused'), { response: { status: 403 } });
		mocks.post.mockRejectedValue(refusal);
		mocks.readCluster.mockRejectedValue(refusal);
		mount([file('assets.bin', HUGE)]);

		expect(await screen.findByText('This is a large download')).toBeTruthy();
	});

	it.each([
		['the page was opened through the proxy', PROXY_URL, true],
		['the entity is reached through the proxy', DIRECT_URL, false],
	])("warns and uses the page's own client when %s", async (_what, url, isDirect) => {
		page.url = url;
		vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(isDirect);
		mount([file('assets.bin', HUGE)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		clickDownload();

		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledOnce());
		expect(mocks.fetch).not.toHaveBeenCalled();
	});
});
