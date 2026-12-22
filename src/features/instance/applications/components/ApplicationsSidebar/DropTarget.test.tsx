/** @vitest-environment jsdom */
/**
 * Integration coverage for the react-dropzone / file-selector boundary.
 *
 * `DropTarget` depends on a runtime contract no type can express: react-dropzone hands each
 * picked file to `file-selector`, which defines a `relativePath` on it — `webkitRelativePath`
 * for a folder upload, else `./<name>`. `getFilePath` then strips that `./` prefix to build the
 * destination path. A major bump of either package can quietly change that shape (v19 widened
 * `onDrop` to `<T extends File>`, so TypeScript no longer checks it at all), and the only
 * symptom would be files uploaded as `./name` or dumped in the wrong directory.
 *
 * These tests drive the real hook through the hidden file input, so file-selector's actual
 * output is what gets asserted.
 */
import { fabricProxyMaxRequestBodySize } from '@/config/constants';
import { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import { EditorViewContext, EditorViewContextValue } from '@/features/instance/applications/context/EditorViewContext';
import { maxFileSizeForBody, v8MaxStringLength32Bit } from '@/features/instance/applications/lib/uploadLimit';
import { addCommasToNumbers } from '@/lib/addCommasToNumbers';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	setComponentFile: vi.fn(),
	toast: {
		loading: vi.fn(),
		success: vi.fn(),
		error: vi.fn(),
		dismiss: vi.fn(),
	},
	errorHandler: vi.fn(),
	instanceClient: { defaults: { baseURL: 'https://ins-1.example.com:9925/' } },
}));

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({
		entityId: 'instance-1',
		entityType: 'instance',
		instanceClient: mocks.instanceClient,
	}),
}));
vi.mock('@/features/auth/store/authStore', () => ({
	authStore: { getSignOutGeneration: () => 0 },
}));
vi.mock('@/integrations/api/instance/applications/setComponentFile', () => ({
	setComponentFile: mocks.setComponentFile,
}));
vi.mock('@/react-query/queryClient', () => ({ errorHandler: mocks.errorHandler }));
vi.mock('sonner', () => ({ toast: mocks.toast }));

import { DropTarget } from './DropTarget';

// The editor has `my-app/routes` open, so uploads land inside `routes`.
const openedEntry: DirectoryEntry = {
	name: 'routes',
	path: 'my-app/routes',
	project: 'my-app',
	entries: [],
};

function mount() {
	const value: EditorViewContextValue = {
		rootEntries: [],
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
	};
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<EditorViewContext.Provider value={value}>
				<DropTarget />
			</EditorViewContext.Provider>
		</QueryClientProvider>,
	);
}

/**
 * Select files through the hidden input react-dropzone renders — the same path a click on the
 * drop zone takes. jsdom's `HTMLInputElement.files` is read-only, hence the redefine.
 */
function pickFiles(files: File[]) {
	const input = document.getElementById('dropTarget') as HTMLInputElement;
	Object.defineProperty(input, 'files', { value: files, configurable: true });
	fireEvent.change(input);
}

/** A folder upload arrives as flat files carrying the browser's `webkitRelativePath`. */
function fileInFolder(relativePath: string, contents: string) {
	const file = new File([contents], relativePath.split('/').pop() ?? relativePath, {
		type: 'text/plain',
	});
	Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
	return file;
}

/** A file that reports `size` bytes while holding one, so a test can cross the limit without allocating it. */
function fileOfSize(name: string, size: number) {
	const file = new File(['x'], name, { type: 'application/octet-stream' });
	Object.defineProperty(file, 'size', { value: size });
	return file;
}

function httpError(status: number) {
	const config = { headers: new AxiosHeaders() };
	return new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data: {},
	});
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	mocks.instanceClient.defaults.baseURL = 'https://ins-1.example.com:9925/';
});

describe('DropTarget uploads', () => {
	it('uploads a selected file into the opened directory, base64 encoded', async () => {
		mount();

		pickFiles([new File(['hello'], 'hello.js', { type: 'text/javascript' })]);

		await waitFor(() => expect(mocks.setComponentFile).toHaveBeenCalledTimes(1));
		// `./hello.js` from file-selector — the leading `./` must not reach the server.
		expect(mocks.setComponentFile).toHaveBeenCalledWith(expect.objectContaining({
			project: 'my-app',
			file: 'routes/hello.js',
			encoding: 'base64',
			payload: 'aGVsbG8=',
		}));
		await waitFor(() =>
			expect(mocks.toast.success).toHaveBeenCalledWith(
				'Uploaded 1 file!',
				expect.anything(),
			)
		);
		expect(mocks.toast.error).not.toHaveBeenCalled();
	});

	it('preserves the folder structure of a dropped directory', async () => {
		mount();

		pickFiles([
			fileInFolder('my-folder/index.js', 'a'),
			fileInFolder('my-folder/nested/deep.js', 'b'),
		]);

		await waitFor(() => expect(mocks.setComponentFile).toHaveBeenCalledTimes(2));
		expect(mocks.setComponentFile.mock.calls.map(([request]) => request.file)).toEqual([
			'routes/my-folder/index.js',
			'routes/my-folder/nested/deep.js',
		]);
		expect(mocks.toast.error).not.toHaveBeenCalled();
	});

	it('skips dot files and folders instead of uploading them', async () => {
		mount();

		pickFiles([
			new File(['SECRET=1'], '.env', { type: 'text/plain' }),
			fileInFolder('my-folder/.git/config', 'c'),
		]);

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Rejected uploads',
				expect.objectContaining({
					description: expect.stringContaining('Sensitive files and folders starting with . are skipped.'),
				}),
			)
		);
		expect(mocks.setComponentFile).not.toHaveBeenCalled();
	});
});

describe('DropTarget upload size', () => {
	it('refuses a file whose base64 body would exceed the instance limit, and sends one that fits', async () => {
		const max = maxFileSizeForBody(v8MaxStringLength32Bit);
		mount();

		pickFiles([fileOfSize('fits.bin', max), fileOfSize('too-big.bin', max + 1)]);

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Rejected uploads',
				expect.objectContaining({
					description: `routes/too-big.bin is ${
						addCommasToNumbers(201_314_293)
					} bytes. Files over 201 MB can't be uploaded through Studio.`,
				}),
			)
		);
		expect(mocks.setComponentFile).toHaveBeenCalledTimes(1);
		expect(mocks.setComponentFile).toHaveBeenCalledWith(expect.objectContaining({ file: 'routes/fits.bin' }));
	});

	it("holds an upload through Fabric's proxy to central manager's much smaller limit", async () => {
		mocks.instanceClient.defaults.baseURL = 'https://cm.example.com/HDBInstance/instance-1/operation';
		mount();

		pickFiles([fileOfSize('bundle.js', maxFileSizeForBody(fabricProxyMaxRequestBodySize) + 1)]);

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Rejected uploads',
				expect.objectContaining({
					description: `routes/bundle.js is ${
						addCommasToNumbers(774_145)
					} bytes. Files over 774 KB can't be uploaded while the instance is reached through Fabric's proxy.`,
				}),
			)
		);
		expect(mocks.setComponentFile).not.toHaveBeenCalled();
	});

	it("reports a 413 as the server's limit, and goes on to the next file", async () => {
		mocks.setComponentFile.mockRejectedValueOnce(httpError(413));
		mount();

		pickFiles([new File(['a'], 'first.js'), new File(['b'], 'second.js')]);

		await waitFor(() =>
			expect(mocks.toast.error).toHaveBeenCalledWith(
				'Rejected uploads',
				expect.objectContaining({
					description:
						"routes/first.js is larger than the server accepts. Check the instance's operationsApi.network.maxRequestBodySize and any proxy in front of it.",
				}),
			)
		);
		expect(mocks.setComponentFile.mock.calls.map(([request]) => request.file)).toEqual([
			'routes/first.js',
			'routes/second.js',
		]);
		expect(mocks.errorHandler).not.toHaveBeenCalled();
	});

	it('keeps a 413 refusal in view when a later file fails some other way', async () => {
		const failure = httpError(500);
		mocks.setComponentFile.mockRejectedValueOnce(httpError(413)).mockRejectedValueOnce(failure);
		mount();

		pickFiles([new File(['a'], 'first.js'), new File(['b'], 'second.js')]);

		await waitFor(() => expect(mocks.errorHandler).toHaveBeenCalledWith(failure));
		expect(mocks.toast.error).toHaveBeenCalledWith(
			'Rejected uploads',
			expect.objectContaining({
				description:
					"routes/first.js is larger than the server accepts. Check the instance's operationsApi.network.maxRequestBodySize and any proxy in front of it.",
			}),
		);
	});

	it('still reports any other failure as an error', async () => {
		const failure = httpError(500);
		mocks.setComponentFile.mockRejectedValueOnce(failure);
		mount();

		pickFiles([new File(['a'], 'first.js'), new File(['b'], 'second.js')]);

		await waitFor(() => expect(mocks.errorHandler).toHaveBeenCalledWith(failure));
		expect(mocks.setComponentFile).toHaveBeenCalledTimes(1);
		expect(mocks.toast.error).not.toHaveBeenCalled();
	});
});
