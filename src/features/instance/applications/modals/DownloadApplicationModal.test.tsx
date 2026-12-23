/** @vitest-environment jsdom */
/**
 * Where Harper can't stream the archive, the download modal's job is to be honest about size:
 * `package_component` returns the whole archive as base64 in JSON, and past a few hundred MB
 * decoding it kills the tab with a generic Chrome error and no explanation
 * (HarperFast/studio#1591). These tests cover the up-front size, the warning that fires for a
 * #1591-sized application, the two failure paths that used to leave the "Packaging..."
 * toast spinning forever, and which transport carries the archive (HarperFast/studio#1618).
 */
import { authStore, EntityIds } from '@/features/auth/store/authStore';
import { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import { EditorViewContext, EditorViewContextValue } from '@/features/instance/applications/context/EditorViewContext';
import { FileEntry } from '@/features/instance/applications/context/fileEntry';
import {
	ArchiveNotStreamedError,
	FileFilledError,
	SignInChangedError,
} from '@/integrations/api/instance/applications/packageComponent';
import { HarperRefusalError } from '@/integrations/api/readResponseRefusal';
import { markRestarting, resetRestartTracker } from '@/lib/restart/restartTracker';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	post: vi.fn(),
	getInstanceClient: vi.fn(),
	packaged: vi.fn(),
	downloadComponentArchive: vi.fn(),
	triggerBlobDownload: vi.fn(),
	setWatchedValue: vi.fn(),
	toast: {
		loading: vi.fn(() => 'toast-1'),
		success: vi.fn(),
		error: vi.fn(),
		warning: vi.fn(),
		dismiss: vi.fn(),
	},
}));

vi.mock('@/config/getInstanceClient', async (importOriginal) => ({
	...await importOriginal<typeof import('@/config/getInstanceClient')>(),
	getInstanceClient: mocks.getInstanceClient,
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({
		entityId: 'instance-1',
		entityType: 'instance',
		instanceClient: { post: mocks.post, defaults: { baseURL: pageUrl } },
	}),
}));
vi.mock('@/integrations/api/instance/applications/packageComponent', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/applications/packageComponent')>(),
	downloadComponentArchive: mocks.downloadComponentArchive,
}));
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

let harperVersion: string | undefined;
const DIRECT_URL = 'https://instance-1.example.com:9925/';
let pageUrl = DIRECT_URL;
let versionAnswered: boolean;

function mount(files: FileEntry[]) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});
	if (versionAnswered) {
		queryClient.setQueryData(['registration_info', 'instance-1'], { version: harperVersion });
	}
	const root: DirectoryEntry = { name: 'my-app', path: 'my-app', project: 'my-app', entries: files };
	const openedEntry: FileEntry = {
		name: 'index.js',
		path: 'my-app/index.js',
		project: 'my-app',
		package: 'npm:my-app@2',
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

function clickDownload() {
	fireEvent.click(screen.getByRole('button', { name: /Download/ }));
}

beforeEach(() => {
	harperVersion = undefined;
	pageUrl = DIRECT_URL;
	versionAnswered = true;
	vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(true);
	mocks.packaged.mockReturnValue(new Promise(() => {}));
	mocks.getInstanceClient.mockImplementation(() => ({ post: mocks.post }));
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
	resetRestartTracker();
	delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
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
			expect(mocks.toast.error).toHaveBeenCalledWith('Could not package my-app: Project not found', { id: 'toast-1' })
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

function pickedFile(parts: Record<string, unknown> = {}): FileSystemFileHandle {
	return {
		name: 'my-app.tar.gz',
		getFile: async () => new File([], 'my-app.tar.gz'),
		...parts,
	} as unknown as FileSystemFileHandle;
}

function offerSavePicker(
	result: Promise<FileSystemFileHandle> = Promise.resolve(pickedFile()),
) {
	const picker = vi.fn(() => result);
	(window as { showSaveFilePicker?: unknown }).showSaveFilePicker = picker;
	return picker;
}

describe('DownloadApplicationModal transport', () => {
	beforeEach(() => {
		harperVersion = '5.4.2';
	});

	it('streams into a picked file, with no memory warning even for a #1591-sized application', async () => {
		const picker = offerSavePicker();
		mocks.downloadComponentArchive.mockResolvedValue(undefined);
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.queryByText('This is a large download')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'my-app.tar.gz' }));
		await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Saved my-app.tar.gz', { id: 'toast-1' }));
		expect(mocks.downloadComponentArchive).toHaveBeenCalledWith({
			connection: { id: 'instance-1' },
			project: 'my-app',
			skipNodeModules: true,
			isSignInCurrent: expect.any(Function),
			file: expect.objectContaining({ name: 'my-app.tar.gz' }),
		});
		expect(mocks.packaged).not.toHaveBeenCalled();
		expect(mocks.triggerBlobDownload).not.toHaveBeenCalled();
	});

	it('opens one picker however often Download is pressed while it is open', () => {
		const picker = offerSavePicker(new Promise(() => {}));
		mount([file('index.js', 1_000)]);
		const download = screen.getByRole('button', { name: /Download$/ });

		fireEvent.click(download);
		fireEvent.click(download);

		expect(picker).toHaveBeenCalledOnce();
	});

	it('leaves the modal open and asks Harper for nothing when the picker is dismissed', async () => {
		offerSavePicker(Promise.reject(new DOMException('The user aborted a request.', 'AbortError')));
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await new Promise(resolve => setTimeout(resolve, 0));

		expect(mocks.downloadComponentArchive).not.toHaveBeenCalled();
		expect(mocks.setWatchedValue).not.toHaveBeenCalled();
		expect(mocks.toast.error).not.toHaveBeenCalled();
	});

	it('reports a picker that fails rather than being dismissed, then saves through the browser', async () => {
		const picker = offerSavePicker(Promise.reject(new DOMException('Not allowed in this frame', 'SecurityError')));
		mocks.downloadComponentArchive.mockResolvedValue(new Blob(['gzip-bytes']));
		mount([file('assets.bin', 800_000_000)]);
		expect(screen.queryByText('This is a large download')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				expect.stringContaining('Not allowed in this frame'),
				expect.objectContaining({ description: expect.stringContaining('through the browser') }),
			)
		);
		expect(mocks.downloadComponentArchive).not.toHaveBeenCalled();

		expect(screen.getByText('This is a large download')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Download anyway/ }));

		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalled());
		expect(mocks.downloadComponentArchive.mock.calls[0][0]).toMatchObject({ file: undefined });
		expect(picker).toHaveBeenCalledOnce();
	});

	it('streams into a Blob without a picker, and still warns about a large one', async () => {
		const archive = new Blob(['gzip-bytes']);
		mocks.downloadComponentArchive.mockResolvedValue(archive);
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Download anyway/ }));

		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalledWith(archive, 'my-app.tar.gz'));
		expect(mocks.downloadComponentArchive.mock.calls[0][0]).toMatchObject({ file: undefined });
		expect(mocks.toast.success).toHaveBeenCalledWith('Download ready!', { id: 'toast-1' });
		expect(mocks.packaged).not.toHaveBeenCalled();
	});

	it("reports a streamed failure in Harper's words", async () => {
		offerSavePicker();
		mocks.downloadComponentArchive.mockRejectedValue(new HarperRefusalError('Project not found'));
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith('Could not download my-app: Project not found', {
				id: 'toast-1',
				description: 'my-app.tar.gz was left empty.',
			})
		);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	function warningAction() {
		const [, options] = mocks.toast.warning.mock.calls[0] as unknown as [
			string,
			{ description: string; action: { onClick: () => void } },
		];
		return options;
	}

	it('offers the buffered download, warned, and writes it into the picked file', async () => {
		const writable = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
		offerSavePicker(
			Promise.resolve(
				pickedFile({ createWritable: async () => writable }),
			),
		);
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mocks.packaged.mockResolvedValue({ payload: btoa('gzip-bytes') });
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());
		expect(warningAction().description).toContain('browser memory');
		expect(warningAction().description).toContain('my-app.tar.gz is empty');
		expect(mocks.packaged).not.toHaveBeenCalled();

		warningAction().action.onClick();

		await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Saved my-app.tar.gz', { id: 'toast-1' }));
		expect(mocks.packaged).toHaveBeenCalledOnce();
		expect(mocks.packaged.mock.calls[0][0]).toMatchObject({
			project: 'my-app',
			package: 'npm:my-app@2',
			skip_node_modules: true,
		});
		expect((writable.write.mock.calls[0][0] as Blob).size).toBe('gzip-bytes'.length);
		expect(writable.close).toHaveBeenCalledOnce();
		expect(mocks.triggerBlobDownload).not.toHaveBeenCalled();
	});

	it('says the picked file was left empty when the buffered download fails too', async () => {
		offerSavePicker();
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mocks.packaged.mockRejectedValue(new Error('Project not found'));
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());
		warningAction().action.onClick();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith('Could not package my-app: Project not found', {
				id: 'toast-1',
				description: 'my-app.tar.gz was left empty.',
			})
		);
	});

	it('still saves the buffered download when the warning is answered after the modal is gone', async () => {
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mocks.packaged.mockResolvedValue({ payload: btoa('gzip-bytes') });
		const { unmount } = mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());
		unmount();

		warningAction().action.onClick();

		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalledOnce());
		expect(mocks.toast.success).toHaveBeenCalledWith('Download ready!', { id: 'toast-1' });
	});

	const signOut = () => authStore.signOutLocally('instance-1' as EntityIds);

	it('packages nothing, and leaves the file alone, when the warning is answered after a sign-out', async () => {
		const createWritable = vi.fn();
		offerSavePicker(
			Promise.resolve(pickedFile({ createWritable })),
		);
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());

		signOut();
		warningAction().action.onClick();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('your sign-in to this instance changed'), {
				id: 'toast-1',
				description: 'my-app.tar.gz was left empty.',
			})
		);
		expect(mocks.packaged).not.toHaveBeenCalled();
		expect(createWritable).not.toHaveBeenCalled();
	});

	it('ties a picked download to the sign-in it was started under, not the one there when the picker closes', async () => {
		let pick = (_file: FileSystemFileHandle) => {};
		offerSavePicker(
			new Promise((resolve) => {
				pick = resolve;
			}),
		);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.downloadComponentArchive.mockImplementation(async ({ isSignInCurrent }) => {
			if (!isSignInCurrent()) { throw new SignInChangedError(); }
		});
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		signOut();
		pick(pickedFile());

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				expect.stringContaining('your sign-in to this instance changed'),
				expect.anything(),
			)
		);
		expect(mocks.toast.success).not.toHaveBeenCalled();
		// An error logged here is reported to RUM, and this one is no fault.
		expect(logged).not.toHaveBeenCalled();
	});

	it('packages nothing when a download paused offline resumes after a sign-out', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		harperVersion = '5.2.2';
		onlineManager.setOnline(false);
		try {
			mount([file('index.js', 1_000)]);
			clickDownload();
			// Long enough for React Query to pause it.
			await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
			expect(mocks.toast.error).not.toHaveBeenCalled();
			signOut();
		} finally {
			onlineManager.setOnline(true);
		}

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				expect.stringContaining('your sign-in to this instance changed'),
				{ id: 'toast-1' },
			)
		);
		expect(mocks.packaged).not.toHaveBeenCalled();
		expect(mocks.toast.error).toHaveBeenCalledOnce();
		expect(logged).not.toHaveBeenCalled();
	});

	it('refuses "Download anyway" at once after a sign-out, even while the instance is restarting', async () => {
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());

		signOut();
		markRestarting(['instance-1'], { reach: 'down', ttlMs: 60_000 });
		warningAction().action.onClick();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				expect.stringContaining('your sign-in to this instance changed'),
				{ id: 'toast-1' },
			)
		);
	});

	it('names the file, and reports no app error, when another download filled it during a streamed one', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		harperVersion = '5.4.2';
		offerSavePicker();
		mocks.downloadComponentArchive.mockRejectedValue(new FileFilledError());
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Could not save my-app.tar.gz: it is no longer empty, so it was left as it is.',
				{ id: 'toast-1' },
			)
		);
		expect(logged).not.toHaveBeenCalled();
	});

	it('leaves a file alone that a later download has filled since the warning', async () => {
		const createWritable = vi.fn();
		offerSavePicker(Promise.resolve(pickedFile({ createWritable, getFile: async () => new File(['newer'], 'f') })));
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());

		warningAction().action.onClick();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Could not save my-app.tar.gz: it is no longer empty, so it was left as it is.',
				{ id: 'toast-1' },
			)
		);
		expect(mocks.packaged).not.toHaveBeenCalled();
		expect(createWritable).not.toHaveBeenCalled();
	});

	it('leaves a file alone that another download fills while this one is packaged', async () => {
		const createWritable = vi.fn();
		let contents = '';
		offerSavePicker(Promise.resolve(pickedFile({ createWritable, getFile: async () => new File([contents], 'f') })));
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mocks.packaged.mockImplementation(async () => {
			contents = 'newer';
			return { payload: btoa('older') };
		});
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());

		warningAction().action.onClick();

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Could not save my-app.tar.gz: it is no longer empty, so it was left as it is.',
				{ id: 'toast-1' },
			)
		);
		expect(createWritable).not.toHaveBeenCalled();
	});

	it.each([
		['NotFoundError', 1],
		['NotAllowedError', 0],
	])('packages for a picked file whose check fails with %s: %i', async (name, packaged) => {
		const getFile = async () => {
			throw new DOMException('Not now', name);
		};
		offerSavePicker(Promise.resolve(pickedFile({ getFile })));
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mocks.packaged.mockRejectedValue(new Error('packaged'));
		mount([file('index.js', 1_000)]);
		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));
		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());

		warningAction().action.onClick();

		await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledOnce());
		expect(mocks.packaged).toHaveBeenCalledTimes(packaged);
	});

	it('stays on the proxy the page was opened through, though the entity now reads as direct', async () => {
		harperVersion = '5.4.2';
		pageUrl = 'https://fabric.example.com/HDBInstance/instance-1/operation';
		const capture = vi.spyOn(authStore, 'captureSignIn');
		const picker = offerSavePicker();
		mount([file('index.js', 1_000)]);

		clickDownload();

		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledOnce());
		expect(picker).not.toHaveBeenCalled();
		expect(mocks.getInstanceClient).not.toHaveBeenCalledWith({ id: 'instance-1' });
		expect(capture).toHaveBeenCalledWith('instance-1', { proxied: true });
	});

	it('packages with a client built then, not the one the page opened with', async () => {
		harperVersion = '5.2.2';
		mount([file('index.js', 1_000)]);
		expect(mocks.getInstanceClient).not.toHaveBeenCalledWith({ id: 'instance-1' });

		clickDownload();

		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledOnce());
		expect(mocks.getInstanceClient).toHaveBeenCalledWith({ id: 'instance-1' });
	});

	it('waits for the version before choosing a download, or warning about one', () => {
		versionAnswered = false;
		offerSavePicker();
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.queryByText('This is a large download')).toBeNull();
		expect((screen.getByRole('button', { name: /Download/ }) as HTMLButtonElement).disabled).toBe(true);
	});

	it.each([
		['a Fabric Connect proxy connection', '5.4.2', false],
		['a Harper that predates the stream', '5.2.2', true],
		['an unreadable version', undefined, true],
	])('keeps the buffered download, and its warning, on %s', async (_case, version, direct) => {
		harperVersion = version;
		vi.mocked(authStore.isDirectConnection).mockReturnValue(direct);
		const picker = offerSavePicker();
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		clickDownload();

		await waitFor(() => expect(mocks.packaged).toHaveBeenCalledOnce());
		expect(picker).not.toHaveBeenCalled();
		expect(mocks.downloadComponentArchive).not.toHaveBeenCalled();
	});
});
