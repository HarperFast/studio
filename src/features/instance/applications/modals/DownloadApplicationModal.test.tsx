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
import { ArchiveNotStreamedError } from '@/integrations/api/instance/applications/packageComponent';
import { HarperRefusalError } from '@/integrations/api/readResponseRefusal';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	packageComponent: vi.fn(),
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

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ entityId: 'instance-1', entityType: 'instance' }),
}));
vi.mock('@/integrations/api/instance/applications/packageComponent', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/applications/packageComponent')>(),
	usePackageComponentMutation: () => ({ mutate: mocks.packageComponent, isPending: false, isSuccess: false }),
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

/** What `registration_info` reports, or undefined when the version can't be read. */
let harperVersion: string | undefined;

function mount(files: FileEntry[]) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	if (harperVersion) {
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

/** Click Download and hand back the callbacks the modal passed to the mutation. */
function clickDownload() {
	fireEvent.click(screen.getByRole('button', { name: /Download/ }));
	const [, options] = mocks.packageComponent.mock.calls.at(-1)!;
	return options as {
		onSuccess: (response: { payload: string }) => void;
		onError: (error: Error) => void;
	};
}

beforeEach(() => {
	harperVersion = undefined;
	vi.spyOn(authStore, 'isDirectConnection').mockReturnValue(true);
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.restoreAllMocks();
	delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
});

describe('DownloadApplicationModal size warning', () => {
	it('states the package size up front, before anything is packaged', () => {
		mount([file('index.js', 2_000_000), file('README.md', 1_000_000)]);

		expect(screen.getByText(/About 3 MB across 2 files/)).toBeTruthy();
		expect(mocks.packageComponent).not.toHaveBeenCalled();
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

	it('downloads with the size known but does not block the request', () => {
		mount([file('assets.bin', 800_000_000)]);

		clickDownload();

		expect(mocks.packageComponent).toHaveBeenCalledTimes(1);
		expect(mocks.packageComponent.mock.calls[0][0]).toMatchObject({ project: 'my-app', skipNodeModules: true });
	});
});

describe('DownloadApplicationModal failure reporting', () => {
	it('resolves the loading toast into an error when packaging fails', () => {
		mount([file('index.js', 1_000)]);

		clickDownload().onError(new Error('ERR_STRING_TOO_LONG'));

		expect(mocks.toast.error).toHaveBeenCalledWith(
			expect.stringContaining('ERR_STRING_TOO_LONG'),
			{ id: 'toast-1' },
		);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it('reports a decode failure instead of letting it escape into react-query', () => {
		mount([file('index.js', 1_000)]);
		const options = clickDownload();

		const atobSpy = vi.spyOn(globalThis, 'atob').mockImplementation(() => {
			throw new RangeError('Invalid string length');
		});
		try {
			expect(() => options.onSuccess({ payload: 'whatever' })).not.toThrow();
		} finally {
			atobSpy.mockRestore();
		}

		expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('too large'), { id: 'toast-1' });
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it('decodes a real payload and saves it as a .tar.gz', () => {
		mount([file('index.js', 1_000)]);

		clickDownload().onSuccess({ payload: btoa('gzip-bytes') });

		expect(mocks.toast.success).toHaveBeenCalledWith('Download ready!', { id: 'toast-1' });
		expect(mocks.triggerBlobDownload).toHaveBeenCalledOnce();
		const [blob, name] = mocks.triggerBlobDownload.mock.calls[0] as [Blob, string];
		expect(blob.size).toBe('gzip-bytes'.length);
		expect(name).toBe('my-app.tar.gz');
	});
});

/** Chromium's save picker, resolving to a handle the modal passes on without writing to it itself. */
function offerSavePicker(
	result: Promise<FileSystemFileHandle> = Promise.resolve({ name: 'my-app.tar.gz' } as FileSystemFileHandle),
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
			file: { name: 'my-app.tar.gz' },
		});
		expect(mocks.packageComponent).not.toHaveBeenCalled();
		expect(mocks.triggerBlobDownload).not.toHaveBeenCalled();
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

	it('reports a picker that fails rather than being dismissed', async () => {
		offerSavePicker(Promise.reject(new DOMException('Not allowed in this frame', 'SecurityError')));
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('Not allowed in this frame'))
		);
		expect(mocks.downloadComponentArchive).not.toHaveBeenCalled();
	});

	// Without the picker the browser holds the whole streamed archive as a Blob before saving it, so the
	// caution still applies.
	it('streams into a Blob without a picker, and still warns about a large one', async () => {
		const archive = new Blob(['gzip-bytes']);
		mocks.downloadComponentArchive.mockResolvedValue(archive);
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Download anyway/ }));

		await waitFor(() => expect(mocks.triggerBlobDownload).toHaveBeenCalledWith(archive, 'my-app.tar.gz'));
		expect(mocks.downloadComponentArchive.mock.calls[0][0]).toMatchObject({ file: undefined });
		expect(mocks.toast.success).toHaveBeenCalledWith('Download ready!', { id: 'toast-1' });
		expect(mocks.packageComponent).not.toHaveBeenCalled();
	});

	it("reports a streamed failure in Harper's words", async () => {
		offerSavePicker();
		mocks.downloadComponentArchive.mockRejectedValue(new HarperRefusalError('Project not found'));
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith('Could not download my-app: Project not found', { id: 'toast-1' })
		);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	// The streamed path showed no caution, so the buffered retry has to be the user's call.
	it('offers the buffered download, warned, when the node that answers does not stream', async () => {
		offerSavePicker();
		mocks.downloadComponentArchive.mockRejectedValue(new ArchiveNotStreamedError('my-app'));
		mount([file('index.js', 1_000)]);

		fireEvent.click(screen.getByRole('button', { name: /Download$/ }));

		await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalled());
		const [, options] = mocks.toast.warning.mock.calls[0] as unknown as [
			string,
			{ description: string; action: { onClick: () => void } },
		];
		expect(options.description).toContain('browser memory');
		expect(mocks.packageComponent).not.toHaveBeenCalled();

		options.action.onClick();

		expect(mocks.packageComponent).toHaveBeenCalledOnce();
		expect(mocks.packageComponent.mock.calls[0][0]).toMatchObject({
			project: 'my-app',
			packageName: 'npm:my-app@2',
			skipNodeModules: true,
		});
	});

	it.each([
		['a Fabric Connect proxy connection', '5.4.2', false],
		['a Harper that predates the stream', '5.2.2', true],
		['an unreadable version', undefined, true],
	])('keeps the buffered download, and its warning, on %s', (_case, version, direct) => {
		harperVersion = version;
		vi.mocked(authStore.isDirectConnection).mockReturnValue(direct);
		const picker = offerSavePicker();
		mount([file('assets.bin', 800_000_000)]);

		expect(screen.getByText('This is a large download')).toBeTruthy();
		clickDownload();

		expect(mocks.packageComponent).toHaveBeenCalledOnce();
		expect(picker).not.toHaveBeenCalled();
		expect(mocks.downloadComponentArchive).not.toHaveBeenCalled();
	});
});
