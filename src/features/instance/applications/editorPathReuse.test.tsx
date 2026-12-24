/** @vitest-environment jsdom */
/**
 * What the editor shows for a path after the file at that path is deleted, overwritten, renamed or
 * moved. A file's unsaved edits live in a session-storage buffer keyed by its path, and its loaded
 * contents in a query keyed by its path, so anything that changes which file a path names has to
 * change those two as well. Also what a delete takes, once the focus, the selection or the paths moved.
 *
 * Rendered against the real provider, file tree, content viewer and modals, with only the instance
 * client (an in-memory file system), the router, permissions and Monaco mocked. The Monaco double
 * keeps a model per path the way `keepCurrentModel` does, because that is where a reused path's old
 * text survives once the buffer and the query are gone.
 */
import { authStore } from '@/features/auth/store/authStore';
import { editorFileContentKey } from '@/features/instance/applications/context/editorFileContent';
import type { EditorViewContextValue } from '@/features/instance/applications/context/EditorViewContext';
import { holdForSave, isRenaming, startRename } from '@/features/instance/applications/lib/editorSaveInterlock';
import { getComponentFileQueryKey } from '@/integrations/api/instance/applications/getComponentFile';
import { emitToListeners } from '@/lib/events/listener';
import { setWatchedValue } from '@/lib/events/watcher';
import { sleep } from '@/lib/sleep';
import { clearSessionStorage } from '@/lib/storage/clearSessionStorage';
import { readSessionValue } from '@/lib/storage/sessionStorageStore';
import { FakeLockManager } from '@/test/fakeWebLocks';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
	act,
	cleanup,
	configure,
	fireEvent,
	render,
	type RenderResult,
	screen,
	waitFor,
	within,
} from '@testing-library/react';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import type { ComponentProps, ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
	const post = vi.fn();
	class FakeModel {
		readonly uri: { toString(): string };
		disposed = false;
		private editors = 0;
		private readonly attachListeners = new Set<() => void>();
		private readonly contentListeners = new Set<(fromEdit: boolean) => void>();
		private readonly history: string[] = [];
		constructor(readonly path: string, public text: string) {
			this.uri = { toString: () => `file:///${path}` };
		}
		getValue() {
			harness.modelReads += 1;
			return this.text;
		}
		/** Clears the undo history, as Monaco's does. */
		setValue(text: string) {
			this.history.length = 0;
			this.change(text, true);
		}
		/** How @monaco-editor/react applies a changed `value`: an undoable edit that fires no `onChange`. */
		applyValue(text: string) {
			this.history.push(this.text);
			this.change(text, false);
		}
		type(text: string) {
			this.history.push(this.text);
			this.change(text, true);
		}
		undo() {
			const previous = this.history.pop();
			if (previous !== undefined) {
				this.change(previous, true);
			}
		}
		onDidChangeContent(listener: (fromEdit: boolean) => void) {
			this.contentListeners.add(listener);
			return { dispose: () => void this.contentListeners.delete(listener) };
		}
		private change(text: string, fromEdit: boolean) {
			this.text = text;
			for (const listener of this.contentListeners) {
				listener(fromEdit);
			}
		}
		isAttachedToEditor() {
			return this.editors > 0;
		}
		onDidChangeAttached(listener: () => void) {
			this.attachListeners.add(listener);
			return { dispose: () => void this.attachListeners.delete(listener) };
		}
		setAttached(change: 1 | -1) {
			this.editors += change;
			for (const listener of this.attachListeners) {
				listener();
			}
			// Monaco's detach goes on to clear the view's decorations on the model, which throws once disposed.
			if (this.disposed) {
				throw new Error('Model is disposed!');
			}
		}
		isDisposed() {
			return this.disposed;
		}
		dispose() {
			this.disposed = true;
			if (models.get(this.path) === this) {
				models.delete(this.path);
			}
		}
	}
	const models = new Map<string, FakeModel>();
	return {
		post,
		instanceParams: {
			instanceClient: { post } as unknown as AxiosInstance,
			entityId: 'ins-1',
			entityType: 'instance' as const,
		},
		routeParams: { instanceId: 'ins-1' },
		search: {},
		navigate: () => Promise.resolve(),
		tree: {} as { onDrop?: (items: Array<{ index: string }>, target: unknown) => Promise<unknown> },
		shown: [] as Array<{ path: string; value: string; incoming?: string; readOnly: boolean }>,
		/** Writes, keyed `operation:path`, that land and then fail as if no answer came back. */
		unanswered: new Set<string>(),
		/** Writes, keyed `operation:path`, that the instance refuses without applying them. */
		refused: new Set<string>(),
		modelReads: 0,
		holds: new Map<string, { promise: Promise<void>; release: () => void }>(),
		models,
		FakeModel,
		editor: { undo: () => undefined as void },
		monaco: {
			Uri: { parse: (path: string) => ({ toString: () => `file:///${path}` }) },
			editor: { getModels: () => [...models.values()] },
		},
	};
});

vi.mock('@/config/useInstanceClient', () => ({ useInstanceClientIdParams: () => harness.instanceParams }));
vi.mock('@/config/useEntityRestURL', () => ({ useEntityRestURL: () => '' }));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => harness.routeParams,
	useSearch: () => harness.search,
	useNavigate: () => harness.navigate,
}));
vi.mock('@/hooks/usePermissions', () => ({ useInstanceBrowseManagePermission: () => true }));
vi.mock('@/features/instance/applications/hooks/useBranchedDatabases', () => ({
	useApplicationBranchedDatabases: () => ({ setting: undefined }),
	useApplicationsBranchedDatabases: () => ({ settings: [], known: false }),
	useDiscardsDroppedBranches: () => undefined,
	usePayloadBranchedDatabasesAvailable: () => false,
	invalidateApplicationConfiguration: vi.fn(),
}));
vi.mock('@/hooks/useMonacoTheme', () => ({ useMonacoTheme: () => 'vs' }));
vi.mock('@/features/instance/applications/hooks/useApplicationTypeIntelligence', () => ({
	useApplicationTypeIntelligence: () => ({ typeAcquisitionBudgetExhausted: false }),
}));
vi.mock('@/features/instance/applications/hooks/useCodeNavigation', () => ({ useCodeNavigation: () => undefined }));
vi.mock('@/features/instance/applications/components/TextEditorView/harper-language', () => ({
	configureHarperLanguageSupport: () => undefined,
}));
vi.mock('@/features/instance/applications/shortcuts', () => ({
	useGlobalShortcutKeys: () => undefined,
	registerWithEditor: () => () => undefined,
}));
// Every overwrite in these tests is one the user confirmed.
vi.mock('@/features/instance/applications/modals/confirmOverwrite', () => ({
	confirmOverwrite: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@monaco-editor/react', () => ({ loader: { __getMonacoInstance: () => harness.monaco } }));
// A textarea over the path's model, with @monaco-editor/react 4.7.0's rules: an existing model is reused
// as it is, `value` seeds a new model and is applied only once it changes, never when undefined. A
// read-only editor takes it with `setValue` even when the text is unchanged; an editable one takes a
// different text as an undoable edit. Typing and Ctrl+Z are refused while read-only, and changes reach
// the last `onChange` subscribed, which a read-only editor's undefined prop doesn't drop.
vi.mock('@/lib/monaco/MonacoEditor', async () => {
	const { useEffect, useReducer, useRef } = await import('react');
	function Editor({ path, value, onChange, onMount, options }: {
		path: string;
		value?: string;
		onChange?: (value: string) => void;
		onMount?: (editor: unknown, monaco: unknown) => void;
		options?: { readOnly?: boolean };
	}) {
		const [, rerender] = useReducer((renders: number) => renders + 1, 0);
		let model = harness.models.get(path);
		if (!model) {
			model = new harness.FakeModel(path, value ?? '');
			harness.models.set(path, model);
		}
		const shownModel = model;
		const live = useRef({ model: shownModel, onChange, readOnly: !!options?.readOnly });
		live.current = { model: shownModel, onChange, readOnly: !!options?.readOnly };
		const subscribed = useRef(onChange);
		harness.editor.undo = () => {
			if (!live.current.readOnly) {
				live.current.model.undo();
			}
		};
		useEffect(() => {
			shownModel.setAttached(1);
			const subscription = shownModel.onDidChangeContent(fromEdit => {
				rerender();
				if (fromEdit) {
					subscribed.current?.(shownModel.text);
				}
			});
			return () => {
				subscription.dispose();
				shownModel.setAttached(-1);
			};
		}, [shownModel]);
		const mount = useRef(onMount);
		useEffect(() => {
			mount.current?.({
				getModel: () => live.current.model,
				setValue: (text: string) => live.current.model.setValue(text),
				focus: () => undefined,
				getAction: () => undefined,
			}, {});
		}, []);
		const appliedValue = useRef(value);
		useEffect(() => {
			if (appliedValue.current === value) {
				return;
			}
			appliedValue.current = value;
			if (value === undefined) {
				return;
			}
			if (live.current.readOnly) {
				shownModel.setValue(value);
			} else if (shownModel.text !== value) {
				shownModel.applyValue(value);
			}
		}, [value, shownModel]);
		// Declared after the `value` effect, as in @monaco-editor/react, so a commit that changes both hands
		// the change from `value` to the previous subscription.
		useEffect(() => {
			if (onChange) {
				subscribed.current = onChange;
			}
		}, [onChange]);
		harness.shown.push({ path, value: model.text, incoming: value, readOnly: !!options?.readOnly });
		return (
			<textarea
				aria-label="Editor"
				data-path={path}
				value={model.text}
				readOnly={options?.readOnly}
				onChange={event => {
					if (!live.current.readOnly) {
						shownModel.type(event.target.value);
					}
				}}
			/>
		);
	}
	return { Editor };
});
vi.mock('@/features/instance/applications/components/ApplicationsSidebar/FileTreeContextMenu', () => ({
	FileTreeContextMenu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/features/instance/applications/components/NewApplication', () => ({ NewApplication: () => null }));
vi.mock('react-complex-tree', async importOriginal => {
	const actual = await importOriginal<typeof import('react-complex-tree')>();
	return {
		...actual,
		ControlledTreeEnvironment: (props: ComponentProps<typeof actual.ControlledTreeEnvironment>) => {
			harness.tree.onDrop = props.onDrop as typeof harness.tree.onDrop;
			return <actual.ControlledTreeEnvironment {...props} />;
		},
	};
});

import { ApplicationsSidebar } from '@/features/instance/applications/components/ApplicationsSidebar';
import { execute as setComponentFileTool } from '@/features/instance/applications/components/Chat/tools/setComponentFile/execute';
import { ContentViewer } from '@/features/instance/applications/components/ContentViewer';
import { EditorViewProvider } from '@/features/instance/applications/context/EditorViewProvider';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { AddDirectoryOrFileModal } from '@/features/instance/applications/modals/AddDirectoryOrFileModal';
import { confirmOverwrite } from '@/features/instance/applications/modals/confirmOverwrite';
import { DeleteDirectoryOrFileModal } from '@/features/instance/applications/modals/DeleteDirectoryOrFileModal';
import { RenameFileModal } from '@/features/instance/applications/modals/RenameFileModal';
const writeAccess = vi.hoisted(() => ({ denied: false }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: (operation: string) => !(writeAccess.denied && operation === 'set_component_file'),
}));

const files = new Map<string, string>();
const directories = new Set<string>();

function isAtOrUnder(path: string, target: string) {
	return path === target || path.startsWith(`${target}/`);
}

function addParents(path: string) {
	const parts = path.split('/');
	for (let i = 1; i < parts.length; i++) {
		directories.add(parts.slice(0, i).join('/'));
	}
}

type Node = { name: string; entries?: Node[] };
function buildTree(): Node[] {
	const root: Node = { name: '', entries: [] };
	const nodeAt = (path: string): Node => {
		let node = root;
		for (const name of path.split('/')) {
			let child = node.entries!.find(entry => entry.name === name);
			if (!child) {
				child = { name, entries: [] };
				node.entries!.push(child);
			}
			node = child;
		}
		return node;
	};
	for (const directory of [...directories].sort()) {
		nodeAt(directory);
	}
	for (const path of [...files.keys()].sort()) {
		const parts = path.split('/');
		nodeAt(parts.slice(0, -1).join('/')).entries!.push({ name: parts[parts.length - 1] });
	}
	return root.entries!;
}

function seed(contents: Record<string, string>) {
	files.clear();
	directories.clear();
	for (const [path, content] of Object.entries(contents)) {
		files.set(path, content);
		addParents(path);
	}
}

interface OperationBody {
	operation: string;
	project: string;
	file?: string;
	payload?: string;
	encoding?: string;
}

function answer(body: OperationBody) {
	const path = body.file ? `${body.project}/${body.file}` : body.project;
	switch (body.operation) {
		case 'get_components':
			return { name: 'components', entries: buildTree() };
		case 'get_component_file': {
			const content = files.get(path);
			if (content === undefined) {
				throw new Error(`ENOENT: no such file ${path}`);
			}
			return {
				message: body.encoding === 'base64' ? btoa(content) : content,
				size: content.length,
				mtime: 'x',
				birthtime: 'x',
			};
		}
		case 'set_component_file':
			addParents(path);
			if (body.payload === undefined) {
				directories.add(path);
			} else {
				files.set(path, body.encoding === 'base64' ? atob(body.payload) : body.payload);
			}
			return { message: 'Successfully set component' };
		case 'drop_component':
			for (const existing of files.keys()) {
				if (isAtOrUnder(existing, path)) {
					files.delete(existing);
				}
			}
			for (const existing of directories) {
				if (isAtOrUnder(existing, path)) {
					directories.delete(existing);
				}
			}
			return { message: 'Successfully dropped' };
		default:
			throw new Error(`Unexpected operation ${body.operation}`);
	}
}

/** The editor's own reads of a file, not the base64 read a rename copies it with. */
function readsOf(path: string) {
	return harness.post.mock.calls
		.map(([, body]) => body as OperationBody)
		.filter(body =>
			body.operation === 'get_component_file' && `${body.project}/${body.file}` === path && body.encoding !== 'base64'
		).length;
}

function writesOf(path: string) {
	return harness.post.mock.calls
		.map(([, body]) => body as OperationBody)
		.filter(body => body.operation === 'set_component_file' && `${body.project}/${body.file}` === path)
		.map(body => body.encoding === 'base64' && body.payload !== undefined ? atob(body.payload) : body.payload);
}

let view: EditorViewContextValue;
function ViewHandle() {
	view = useEditorView();
	return null;
}

let queryClient: QueryClient;
function editorTree() {
	return (
		<QueryClientProvider client={queryClient}>
			<EditorViewProvider>
				<ApplicationsSidebar />
				<ContentViewer />
				<AddDirectoryOrFileModal />
				<DeleteDirectoryOrFileModal />
				<RenameFileModal />
				<ViewHandle />
			</EditorViewProvider>
		</QueryClientProvider>
	);
}

function renderEditor() {
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(editorTree());
}

/** What the router does when the person goes to another instance: the same page, new params. */
function switchInstance(rerender: (ui: ReturnType<typeof editorTree>) => void, instanceId: string) {
	harness.instanceParams = { ...harness.instanceParams, entityId: instanceId };
	harness.routeParams = { instanceId };
	rerender(editorTree());
}

function editor() {
	return screen.getByRole('textbox', { name: 'Editor' }) as HTMLTextAreaElement;
}

/** Opens a path the way the tree does: focusing it is what opens it. */
async function open(path: string) {
	await waitFor(() => expect(view.entryExists(path)).toBe(true));
	act(() => {
		view.setFocusedItem(path);
		view.setSelectedItems([path]);
	});
	await waitFor(() => expect(view.openedEntry?.path).toBe(path));
}

async function openFile(path: string, expected: string) {
	await open(path);
	await waitFor(() => expect(editor().dataset.path).toBe(path));
	await waitFor(() => expect(editor().value).toBe(expected));
}

function type(text: string) {
	fireEvent.change(editor(), { target: { value: text } });
}

async function deleteSelection(paths: string[]) {
	act(() => view.setSelectedItems(paths));
	act(() => setWatchedValue('ShowDeleteDirectoryOrFileModal', true));
	fireEvent.click(await screen.findByRole('button', { name: /^Delete (File|Directory|Items)$/ }));
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	await waitFor(() => {
		for (const path of paths) {
			expect(view.entryExists(path)).toBe(false);
		}
	});
}

async function moveFocus(path: string) {
	await waitFor(() => expect(view.entryExists(path)).toBe(true));
	act(() => view.setFocusedItem(path));
	await waitFor(() => expect(view.openedEntry?.path).toBe(path));
}

async function askToDelete(name: 'Delete File' | 'Delete Directory' | 'Delete Application', path: string) {
	act(() => setWatchedValue('ShowDeleteDirectoryOrFileModal', true));
	const dialog = await screen.findByRole('dialog', { name });
	expect(within(dialog).getByText(path)).toBeTruthy();
	return within(dialog).getByRole('button', { name });
}

function focusedRow() {
	return document.activeElement?.getAttribute('data-rct-item-id');
}

/** New File / New Directory from whatever entry is open; the modal places it inside or beside that entry. */
async function newEntry(type: 'file' | 'directory', name: string) {
	act(() => setWatchedValue('ShowAddDirectoryOrFileModalType', type));
	fireEvent.change(await screen.findByLabelText('Name'), { target: { value: name } });
	fireEvent.click(screen.getByRole('button', { name: new RegExp(`Add ${type}`) }));
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

const newFile = (name: string) => newEntry('file', name);

async function submitRename(name: string) {
	const input = await screen.findByLabelText('Name');
	fireEvent.change(input, { target: { value: name } });
	fireEvent.submit(input.closest('form')!);
}

async function renameOpenedEntry(name: string) {
	act(() => setWatchedValue('ShowRenameFileModal', true));
	await submitRename(name);
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

function save() {
	act(() => emitToListeners('SaveFile', true));
}

async function upload(name: string, content: string) {
	const input = document.getElementById('dropTarget') as HTMLInputElement;
	await act(async () => {
		fireEvent.change(input, { target: { files: [new File([content], name, { type: 'text/javascript' })] } });
	});
	await waitFor(() => expect(writesOf(`app/${name}`)).toContain(content));
}

function cachedContents(path: string) {
	const [project, ...rest] = path.split('/');
	return queryClient.getQueryData(
		getComponentFileQueryKey({ ...harness.instanceParams, project, file: rest.join('/') }),
	);
}

// Each test walks several modal flows end to end, which a loaded machine can stretch past the defaults.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

beforeAll(() => {
	// Radix dialogs rely on DOM APIs jsdom doesn't implement.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
	if (typeof window.PointerEvent === 'undefined') {
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	}
});

let locks: FakeLockManager;
beforeEach(() => {
	// Browsers have Web Locks, which jsdom lacks, and saves and renames take them.
	locks = new FakeLockManager();
	Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
	clearSessionStorage();
	harness.models.clear();
	harness.shown.length = 0;
	harness.holds.clear();
	harness.unanswered.clear();
	harness.refused.clear();
	harness.instanceParams = { ...harness.instanceParams, entityId: 'ins-1' };
	harness.routeParams = { instanceId: 'ins-1' };
	harness.post.mockReset();
	harness.post.mockImplementation(async (_url: string, body: OperationBody) => {
		const key = `${body.operation}:${body.file ? `${body.project}/${body.file}` : body.project}`;
		const held = harness.holds.get(key);
		if (held) {
			harness.holds.delete(key);
			await held.promise;
		}
		if (harness.refused.delete(key)) {
			throw new Error(`Refused ${key}`);
		}
		const data = answer(body);
		if (harness.unanswered.delete(key)) {
			const sent = { method: 'post', data: JSON.stringify({ operation: body.operation }) };
			throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, sent as InternalAxiosRequestConfig);
		}
		return { data };
	});
});

/** Holds the next `operation` on `path` until the returned function is called. */
function hold(operation: string, path: string) {
	let release!: () => void;
	const promise = new Promise<void>(resolve => {
		release = resolve;
	});
	harness.holds.set(`${operation}:${path}`, { promise, release });
	return async () => {
		await act(async () => {
			release();
		});
	};
}

function bufferAt(path: string, entity = 'ins-1') {
	return readSessionValue(editorFileContentKey(entity, path), undefined as string | undefined);
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	writeAccess.denied = false;
	Reflect.deleteProperty(navigator, 'locks');
});

describe('a session that cannot write component files', () => {
	it('opens a file read-only', async () => {
		seed({ 'app/a.js': 'saved a' });
		writeAccess.denied = true;
		renderEditor();

		await openFile('app/a.js', 'saved a');

		expect(editor().readOnly).toBe(true);
	});

	it('sends nothing on Save, even with a draft left from an earlier session', async () => {
		seed({ 'app/a.js': 'saved a' });
		sessionStorage.setItem(editorFileContentKey('ins-1', 'app/a.js'), JSON.stringify('left-over draft'));
		writeAccess.denied = true;
		renderEditor();
		await openFile('app/a.js', 'left-over draft');

		save();
		await act(async () => {});

		expect(writesOf('app/a.js')).toEqual([]);
	});
});

describe('a deleted file re-created at the same path', () => {
	it('opens empty, and Save writes nothing of the deleted file into it', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const reads = readsOf('app/a.js');

		await deleteSelection(['app/a.js']);
		expect(readsOf('app/a.js')).toBe(reads);
		await open('app/b.js');
		await newFile('a.js');

		await waitFor(() => expect(view.openedEntry?.path).toBe('app/a.js'));
		await waitFor(() => expect(editor().value).toBe(''));
		save();
		expect(writesOf('app/a.js')).toEqual(['']);
	});

	it('shows nothing of the deleted file while the new one loads, and takes no typing until it has', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');

		await deleteSelection(['app/a.js']);
		expect(cachedContents('app/a.js')).toBeUndefined();
		await open('app/b.js');
		harness.shown.length = 0;
		const loaded = hold('get_component_file', 'app/a.js');
		await newFile('a.js');

		await waitFor(() => expect(editor().dataset.path).toBe('app/a.js'));
		expect(editor().readOnly).toBe(true);
		type('typed before it loaded');
		expect(bufferAt('app/a.js')).toBeUndefined();

		await loaded();
		await waitFor(() => expect(editor().readOnly).toBe(false));
		expect(editor().value).toBe('');
		const shownForNewFile = harness.shown.filter(shown => shown.path === 'app/a.js').map(shown => shown.value);
		expect(new Set(shownForNewFile)).toEqual(new Set(['']));
	});

	it('forgets every buffer under a deleted folder, and only under it', async () => {
		seed({ 'app/lib/x.js': 'saved x', 'app/lib/deep/y.js': 'saved y', 'app/library.js': 'saved library' });
		renderEditor();
		await openFile('app/lib/x.js', 'saved x');
		type('unsaved x');
		await openFile('app/lib/deep/y.js', 'saved y');
		type('unsaved y');
		await openFile('app/library.js', 'saved library');
		type('unsaved library');

		await open('app/lib');
		await deleteSelection(['app/lib']);
		expect(cachedContents('app/lib/x.js')).toBeUndefined();
		expect(cachedContents('app/lib/deep/y.js')).toBeUndefined();

		await openFile('app/library.js', 'unsaved library');

		await open('app');
		await newEntry('directory', 'lib');
		await open('app/lib');
		await newEntry('file', 'x.js');
		await waitFor(() => expect(view.openedEntry?.path).toBe('app/lib/x.js'));
		await waitFor(() => expect(editor().value).toBe(''));
	});
});

describe('a delete', () => {
	it('takes the file the focus moved to, not the one still selected', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/a.js');
		await moveFocus('app/b.js');

		fireEvent.click(await askToDelete('Delete File', 'app/b.js'));

		await waitFor(() => expect([...files.keys()]).toEqual(['app/a.js']));
	});

	it('keeps its target when an earlier one finishes behind its dialog and selects the application', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b', 'app/c.js': 'saved c' });
		renderEditor();
		await open('app/a.js');
		const dropped = hold('drop_component', 'app/a.js');
		fireEvent.click(await askToDelete('Delete File', 'app/a.js'));
		await waitFor(() => expect(harness.holds.size).toBe(0));
		await open('app/b.js');
		const confirm = await askToDelete('Delete File', 'app/b.js');

		await dropped();
		await waitFor(() => expect(view.selectedItems).toEqual(['app']));
		await waitFor(() => expect(view.entryExists('app/a.js')).toBe(false));
		expect(confirm.textContent).toBe(' Delete File');
		fireEvent.click(confirm);

		await waitFor(() => expect([...files.keys()]).toEqual(['app/c.js']));
	});

	it('falls back to the folder the file was in, which is what a second one takes', async () => {
		seed({ 'app/lib/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/lib/a.js');
		act(() => view.setExpandedItems(['app', 'app/lib']));
		const listed = hold('get_components', 'undefined');
		fireEvent.click(await askToDelete('Delete File', 'app/lib/a.js'));
		await waitFor(() => expect(focusedRow()).toBe('app/lib'));

		fireEvent.click(await askToDelete('Delete Directory', 'app/lib'));

		await waitFor(() => expect([...files.keys()]).toEqual(['app/b.js']));
		await listed();
	});

	it('of an application moves the keyboard focus to the first row, and the reloaded tree leaves it there', async () => {
		seed({ 'app/a.js': 'saved a', 'other/b.js': 'saved b' });
		renderEditor();
		await open('app');
		const listed = hold('get_components', 'undefined');

		fireEvent.click(await askToDelete('Delete Application', 'app'));
		await waitFor(() => expect(focusedRow()).toBe('newApplication'));

		await listed();
		await waitFor(() => expect(view.entryExists('app')).toBe(false));
		expect(focusedRow()).toBe('newApplication');
	});

	it('takes the directory that was just added, even in a folder that was collapsed', async () => {
		seed({ 'app/lib/a.js': 'saved a' });
		renderEditor();
		await open('app/lib');
		act(() => view.setExpandedItems(['app']));
		const listed = hold('get_components', 'undefined');
		await newEntry('directory', 'added');
		await act(() => sleep(1));
		await listed();
		await waitFor(() => expect(focusedRow()).toBe('app/lib/added'));

		fireEvent.click(await askToDelete('Delete Directory', 'app/lib/added'));

		await waitFor(() => expect([...directories]).toEqual(['app', 'app/lib']));
	});

	it('moves the keyboard focus to the tree once, not again when the tree changes', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/a.js');
		act(() => view.setExpandedItems(['app']));
		fireEvent.click(await askToDelete('Delete File', 'app/a.js'));
		await waitFor(() => expect(focusedRow()).toBe('app'));
		const elsewhere = document.body.appendChild(document.createElement('input'));
		elsewhere.focus();

		files.set('app/c.js', 'saved c');
		await act(() => view.reloadRootEntries());
		await waitFor(() => expect(view.entryExists('app/c.js')).toBe(true));
		await act(() => sleep(1));

		expect(document.activeElement).toBe(elsewhere);
		elsewhere.remove();
	});

	it.each(['pointerDown', 'keyDown'] as const)(
		'leaves the keyboard where the person took it (%s) before the tree lists a new directory',
		async event => {
			seed({ 'app/a.js': 'saved a' });
			renderEditor();
			await open('app/a.js');
			const listed = hold('get_components', 'undefined');
			await newEntry('directory', 'added');
			await act(() => sleep(1));
			const elsewhere = document.body.appendChild(document.createElement('input'));
			elsewhere.focus();
			fireEvent[event](elsewhere);

			await listed();
			await waitFor(() => expect(view.entryExists('app/added')).toBe(true));
			await act(() => sleep(1));

			expect(document.activeElement).toBe(elsewhere);
			elsewhere.remove();
		},
	);

	it('takes the file that opened before the tree listed a new directory, not the directory', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/a.js');
		const listed = hold('get_components', 'undefined');
		await newEntry('directory', 'added');
		await open('app/b.js');

		await listed();
		await waitFor(() => expect(focusedRow()).toBe('app/b.js'));

		fireEvent.click(await askToDelete('Delete File', 'app/b.js'));
		await waitFor(() => expect([...files.keys()]).toEqual(['app/a.js']));
		expect(directories.has('app/added')).toBe(true);
	});

	it('is called off when the person goes to another instance, where the same paths can exist', async () => {
		seed({ 'app/a.js': 'saved a' });
		const { rerender } = renderEditor();
		await open('app/a.js');
		await askToDelete('Delete File', 'app/a.js');

		act(() => switchInstance(rerender, 'ins-2'));

		expect(screen.queryByRole('dialog')).toBeNull();
	});
});

describe('a file overwritten through New File', () => {
	it('shows the now-empty file instead of its old contents', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');

		await newFile('a.js');

		expect(files.get('app/a.js')).toBe('');
		await waitFor(() => expect(editor().value).toBe(''));
	});

	it('drops the unsaved edits it had, so Save cannot write them over the new file', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');

		await newFile('a.js');

		await waitFor(() => expect(editor().value).toBe(''));
		save();
		expect(writesOf('app/a.js')).toEqual(['']);
	});
});

describe('undo in the text editor', () => {
	it('reads nothing back from the model while typing', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		harness.modelReads = 0;

		type('saved a, edited');
		type('saved a, edited twice');

		expect(harness.modelReads).toBe(0);
	});

	it('still undoes typing', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('saved a, edited');
		type('saved a, edited twice');

		act(() => harness.editor.undo());

		expect(editor().value).toBe('saved a, edited');
	});

	it("keeps a file's history across switching away and back", async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('saved a, edited');
		await openFile('app/b.js', 'saved b');
		await openFile('app/a.js', 'saved a, edited');

		act(() => harness.editor.undo());

		expect(editor().value).toBe('saved a');
	});
});

describe('a file typed back to its saved text', () => {
	it('has no unsaved edits, after another file was open first', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		await openFile('app/b.js', 'saved b');
		type('unsaved edits to b');
		expect(bufferAt('app/b.js')).toBe('unsaved edits to b');

		type('saved b');

		expect(bufferAt('app/b.js')).toBeUndefined();
	});
});

describe('a file overwritten while it is open', () => {
	it('takes no typing until the new contents load, so its old text cannot be saved back', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		const loaded = hold('get_component_file', 'app/a.js');

		await newFile('a.js');
		await waitFor(() => expect(editor().readOnly).toBe(true));
		type('saved a, edited');
		expect(bufferAt('app/a.js')).toBeUndefined();

		await loaded();
		await waitFor(() => expect(editor().value).toBe(''));
		save();
		expect(writesOf('app/a.js')).toEqual(['']);
	});

	it('cannot be undone back to the replaced file once the new contents load', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');

		await newFile('a.js');
		await waitFor(() => expect(editor().value).toBe(''));
		act(() => harness.editor.undo());

		expect(editor().value).toBe('');
		save();
		expect(writesOf('app/a.js')).toEqual(['']);
	});

	it('cannot be undone back to the replaced file when it had been emptied before', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('');

		await newFile('a.js');
		await waitFor(() => expect(view.openedEntry?.path).toBe('app/a.js'));
		act(() => harness.editor.undo());

		expect(editor().value).toBe('');
		save();
		expect(writesOf('app/a.js')).toEqual(['']);
	});

	it("forgets the old file's edits even when the editor closes before the write lands", async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const written = hold('set_component_file', 'app/a.js');

		act(() => setWatchedValue('ShowAddDirectoryOrFileModalType', 'file'));
		fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'a.js' } });
		fireEvent.click(screen.getByRole('button', { name: /Add file/ }));
		await waitFor(() => expect(harness.holds.size).toBe(0));
		cleanup();
		await written();

		await waitFor(() => expect(bufferAt('app/a.js')).toBeUndefined());
	});

	it('forgets the path on the instance it was written to, even after the page moved to another', async () => {
		seed({ 'app/a.js': 'saved a' });
		const { rerender } = renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		sessionStorage.setItem(editorFileContentKey('ins-2', 'app/a.js'), JSON.stringify('edits on another instance'));
		const written = hold('set_component_file', 'app/a.js');

		act(() => setWatchedValue('ShowAddDirectoryOrFileModalType', 'file'));
		fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'a.js' } });
		fireEvent.click(screen.getByRole('button', { name: /Add file/ }));
		await waitFor(() => expect(harness.holds.size).toBe(0));
		act(() => switchInstance(rerender, 'ins-2'));
		// Unmounted too, so only the mutation's own `onSuccess` runs, with the options of the last render.
		cleanup();
		await written();

		await waitFor(() => expect(bufferAt('app/a.js')).toBeUndefined());
		expect(bufferAt('app/a.js', 'ins-2')).toBe('edits on another instance');
	});
});

describe('a save that lands after another file was opened', () => {
	it('leaves the saved file with no unsaved edits, so the tree stops marking it', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');

		save();
		await openFile('app/b.js', 'saved b');
		expect(bufferAt('app/a.js')).toBe('edits to a');
		await landed();

		await waitFor(() => expect(files.get('app/a.js')).toBe('edits to a'));
		await waitFor(() => expect(bufferAt('app/a.js')).toBeUndefined());
		await openFile('app/a.js', 'edits to a');
	});
});

describe('a file opened while another is saving', () => {
	it('is not marked unsaved when its contents load', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');

		save();
		await open('app/b.js');
		await waitFor(() => expect(editor().value).toBe('saved b'));
		expect(bufferAt('app/b.js')).toBeUndefined();
		await landed();
	});
});

describe('a file saved while another is saving', () => {
	it('takes typing and saves without waiting for the other', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');
		save();
		await waitFor(() => expect(view.isSavingFile).toBe(true));
		await openFile('app/b.js', 'saved b');

		await waitFor(() => expect(editor().readOnly).toBe(false));
		expect(view.isSavingAnyFile).toBe(true);
		type('edits to b');
		save();

		await waitFor(() => expect(files.get('app/b.js')).toBe('edits to b'));
		expect(files.get('app/a.js')).toBe('saved a');
		await landed();
		await waitFor(() => expect(files.get('app/a.js')).toBe('edits to a'));
	});
});

describe('Save pressed again while that file is saving', () => {
	it('sends nothing more, and says nothing, when there is nothing newer to save', async () => {
		const notice = vi.spyOn(toast, 'info');
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');
		save();
		await waitFor(() => expect(view.isSavingFile).toBe(true));

		save();
		await landed();

		await waitFor(() => expect(files.get('app/a.js')).toBe('edits to a'));
		expect(writesOf('app/a.js')).toEqual(['edits to a']);
		expect(notice).not.toHaveBeenCalled();
	});
});

describe('a rename while a file is saving', () => {
	it('waits for the save to land, from any way of opening it', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');
		save();
		await waitFor(() => expect(view.isSavingFile).toBe(true));

		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'c.js' } });
		fireEvent.submit(input.closest('form')!);
		await act(async () => {});

		expect(screen.getByRole('button', { name: 'Rename' })).toHaveProperty('disabled', true);
		expect(writesOf('app/c.js')).toEqual([]);
		await landed();
		await waitFor(() => expect(screen.getByRole('button', { name: 'Rename' })).toHaveProperty('disabled', false));
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(files.get('app/c.js')).toBe('edits to a'));
		expect(files.has('app/a.js')).toBe(false);
	});
});

describe('a save while a rename is in flight', () => {
	it('is refused, so the edits move with the file instead of being lost with the original', async () => {
		const notice = vi.spyOn(toast, 'info');
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const copied = hold('set_component_file', 'app/c.js');

		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'c.js' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.holds.size).toBe(0));
		save();
		await copied();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		expect(notice).toHaveBeenCalledWith('a.js was not saved', expect.anything());
		expect(writesOf('app/a.js')).toEqual([]);
		expect(files.has('app/a.js')).toBe(false);
		expect(bufferAt('app/c.js')).toBe('edits to a');
	});
});

describe('a save while a renamed folder is dropped', () => {
	it('is refused until the old folder is gone', async () => {
		const notice = vi.spyOn(toast, 'info');
		seed({ 'app/lib/x.js': 'saved x', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/lib');
		const dropped = hold('drop_component', 'app/lib');

		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'src' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.holds.size).toBe(0));
		act(() => view.saveFile({ ...harness.instanceParams, project: 'app', file: 'b.js', payload: 'edits to b' }));

		expect(notice).toHaveBeenCalledWith('b.js was not saved', expect.anything());
		await dropped();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(writesOf('app/b.js')).toEqual([]);
	});
});

describe('a move while a file is saving', () => {
	it('is refused until the save lands', async () => {
		const notice = vi.spyOn(toast, 'info');
		seed({ 'app/a.js': 'saved a', 'app/lib/z.js': 'saved z' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');
		save();
		await waitFor(() => expect(view.isSavingFile).toBe(true));

		await act(() => harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' }));

		expect(notice).toHaveBeenCalledWith('Nothing was renamed', expect.anything());
		expect(files.has('app/lib/a.js')).toBe(false);
		await landed();
		await waitFor(() => expect(view.isSavingAnyFile).toBe(false));
		await act(() => harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' }));
		expect(files.get('app/lib/a.js')).toBe('edits to a');
	});

	it('goes ahead on another instance', async () => {
		const notice = vi.spyOn(toast, 'info');
		seed({ 'app/a.js': 'saved a', 'app/lib/z.js': 'saved z' });
		const { rerender } = renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const landed = hold('set_component_file', 'app/a.js');
		save();
		await waitFor(() => expect(view.isSavingFile).toBe(true));
		act(() => switchInstance(rerender, 'ins-2'));
		await waitFor(() => expect(view.entryExists('app/lib')).toBe(true));

		await act(() => harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' }));

		expect(notice).not.toHaveBeenCalledWith('Nothing was renamed', expect.anything());
		await waitFor(() => expect(files.has('app/lib/a.js')).toBe(true));
		await landed();
	});
});

describe('a .env file written from the secrets view', () => {
	async function addSecret(key: string, value: string) {
		fireEvent.click(screen.getByRole('button', { name: /add/i }));
		fireEvent.change(await screen.findByLabelText('Key'), { target: { value: key } });
		fireEvent.change(screen.getByLabelText('Value'), { target: { value } });
		const submit = screen.getByRole('button', { name: /add secret/i });
		await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
		fireEvent.click(submit);
	}

	it('counts as a save, so a move waits for it', async () => {
		const notice = vi.spyOn(toast, 'info');
		seed({ 'app/.env': 'API_KEY=secret123\n', 'app/lib/z.js': 'saved z' });
		renderEditor();
		await open('app/.env');
		await screen.findByText('API_KEY');
		const landed = hold('set_component_file', 'app/.env');

		await addSecret('NEW_KEY', 'value');
		await waitFor(() => expect(harness.holds.size).toBe(0));
		await waitFor(() => expect(view.isSavingFile).toBe(true));
		await act(() => harness.tree.onDrop!([{ index: 'app/.env' }], { targetType: 'item', targetItem: 'app/lib' }));

		expect(notice).toHaveBeenCalledWith('Nothing was renamed', expect.anything());
		expect(files.has('app/lib/.env')).toBe(false);
		await landed();
		await waitFor(() => expect(files.get('app/.env')).toBe('API_KEY=secret123\nNEW_KEY=value\n'));
	});

	it('is refused during a rename, with the reason', async () => {
		const failure = vi.spyOn(toast, 'error');
		seed({ 'app/.env': 'API_KEY=secret123\n', 'app/lib/z.js': 'saved z' });
		renderEditor();
		await open('app/.env');
		await screen.findByText('API_KEY');
		const copied = hold('set_component_file', 'app/lib/.env');
		let move: Promise<unknown> | undefined;
		act(() => {
			move = harness.tree.onDrop!([{ index: 'app/.env' }], { targetType: 'item', targetItem: 'app/lib' });
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));

		await addSecret('NEW_KEY', 'value');

		await waitFor(() => expect(failure).toHaveBeenCalledWith(expect.stringContaining('.env was not saved')));
		expect(writesOf('app/.env')).toEqual([]);
		await copied();
		await act(() => move!);
	});
});

describe('Save pressed twice at once', () => {
	it('sends one write', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');

		act(() => {
			emitToListeners('SaveFile', true);
			emitToListeners('SaveFile', true);
		});

		await waitFor(() => expect(files.get('app/a.js')).toBe('edits to a'));
		expect(writesOf('app/a.js')).toEqual(['edits to a']);
	});
});

describe('another tab on the same instance', () => {
	// Its own query client: what it starts is not this tab's.
	const anotherTab = () => new QueryClient();
	const waiting = async () => (await locks.query()).pending?.length ?? 0;
	const lockCount = async () => {
		const { held = [], pending = [] } = await locks.query();
		return held.length + pending.length;
	};
	const sent = (operation: string) =>
		harness.post.mock.calls.filter(([, body]) => (body as OperationBody).operation === operation);
	const copiesSent = () =>
		sent('get_component_file').filter(([, body]) => (body as OperationBody).encoding === 'base64').length;

	/** That tab's save of `path`, holding its locks until `land` writes `text` there. */
	async function theirSave(path: string, text = 'saved in the other tab') {
		let land!: () => void;
		const saving = holdForSave('ins-1', path, () =>
			new Promise<void>(resolve => {
				land = () => {
					files.set(path, text);
					resolve();
				};
			}));
		await waitFor(async () => expect((await locks.query()).held).toHaveLength(2));
		return {
			land: () =>
				act(async () => {
					land();
					await saving;
				}),
		};
	}

	async function submitRename(name: string) {
		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: name } });
		fireEvent.submit(input.closest('form')!);
	}

	it("holds a save of a file until that tab's rename of it is done, then sends it", async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('edits to a');
		const endRename = (await startRename(anotherTab(), 'ins-1', { paths: ['app/a.js', 'app/c.js'] }))!;

		save();
		await waitFor(async () => expect(await waiting()).toBe(1));

		expect(view.isSavingFile).toBe(true);
		expect(writesOf('app/a.js')).toEqual([]);
		act(() => endRename());
		await waitFor(() => expect(files.get('app/a.js')).toBe('edits to a'));
	});

	// A full sign-out clears the mutation cache; signing out of one instance moves its sign-out generation.
	const signOuts = [
		['a sign-out', () => queryClient.getMutationCache().clear()],
		['a sign-out of the instance', () => vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1)],
	] as const;

	it.each(signOuts)(
		'does not send a save that waited for that tab through %s, and keeps its edits unsaved',
		async (_, signOut) => {
			seed({ 'app/a.js': 'saved a' });
			renderEditor();
			await openFile('app/a.js', 'saved a');
			type('edits to a');
			const endRename = (await startRename(anotherTab(), 'ins-1', { paths: ['app/a.js', 'app/c.js'] }))!;
			save();
			await waitFor(async () => expect(await waiting()).toBe(1));

			act(() => void signOut());
			act(() => endRename());

			await waitFor(async () => expect(await lockCount()).toBe(0));
			await waitFor(() => expect(view.isSavingFile).toBe(false));
			expect(writesOf('app/a.js')).toEqual([]);
			expect(bufferAt('app/a.js')).toBe('edits to a');
			expect(cachedContents('app/a.js')).toMatchObject({ message: 'saved a' });
		},
	);

	it('reports a .env write that waited for that tab through a sign-out of the instance as not saved', async () => {
		seed({ 'app/.env': 'API_KEY=secret123\n' });
		renderEditor();
		await open('app/.env');
		const endRename = (await startRename(anotherTab(), 'ins-1', { paths: ['app/.env', 'app/lib/.env'] }))!;
		let written!: Promise<void>;
		act(() => {
			written = view.writeFile({ ...harness.instanceParams, project: 'app', file: '.env', payload: 'NEW_KEY=value\n' });
		});
		await waitFor(async () => expect(await waiting()).toBe(1));

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		act(() => endRename());

		await expect(written).rejects.toThrow('.env was not saved');
		expect(writesOf('app/.env')).toEqual([]);
	});

	// The file renamed moves with what that tab saved; the file it replaces is replaced after that save.
	it.each([
		['the file', 'app/a.js', 'saved in the other tab'],
		['the file it replaces', 'app/c.js', 'saved a'],
	])("holds a rename until that tab's save of %s lands", async (_, saved, renamedTo) => {
		seed({ 'app/a.js': 'saved a', 'app/c.js': 'saved c' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		const theirs = await theirSave(saved);

		await submitRename('c.js');
		await waitFor(async () => expect(await waiting()).toBe(1));

		expect(copiesSent()).toBe(0);
		await theirs.land();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(files.get('app/c.js')).toBe(renamedTo);
		expect(files.has('app/a.js')).toBe(false);
	});

	it('sends nothing for a rename cancelled from its progress toast while it waits for that tab', async () => {
		const progress = vi.spyOn(toast, 'loading');
		const cancelled = vi.spyOn(toast, 'warning');
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		const theirs = await theirSave('app/a.js');
		await submitRename('c.js');
		await waitFor(async () => expect(await waiting()).toBe(1));

		const cancel = progress.mock.calls.at(-1)![1]!.action as unknown as { onClick: () => void };
		act(() => cancel.onClick());

		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		expect(cancelled).toHaveBeenCalledWith('Rename Cancelled', expect.anything());
		await theirs.land();
		await waitFor(async () => expect(await lockCount()).toBe(0));
		expect(copiesSent()).toBe(0);
		expect(files.get('app/a.js')).toBe('saved in the other tab');
	});

	it("holds that tab's save of a file in a renamed folder, even one never listed here, until the old folder is dropped", async () => {
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		const dropped = hold('drop_component', 'app/lib');
		await submitRename('src');
		await waitFor(() => expect(harness.holds.size).toBe(0));

		const saving = holdForSave('ins-1', 'app/lib/y.js', async () => {
			files.set('app/lib/y.js', 'saved in the other tab');
		});
		await waitFor(async () => expect(await waiting()).toBe(1));

		await dropped();
		await act(() => saving);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(files.get('app/src/x.js')).toBe('saved x');
		expect(files.get('app/lib/y.js')).toBe('saved in the other tab');
	});

	it('moves a file this tab never listed when a folder rename waited for its save in that tab', async () => {
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		files.set('app/lib/y.js', 'made in the other tab');
		const theirs = await theirSave('app/lib/y.js');

		await submitRename('src');
		await waitFor(async () => expect(await waiting()).toBe(1));
		await theirs.land();

		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(files.get('app/src/x.js')).toBe('saved x');
		expect(files.get('app/src/y.js')).toBe('saved in the other tab');
		expect([...files.keys()].filter(path => path.startsWith('app/lib/'))).toEqual([]);
	});

	it.each([
		['a folder', 'app/lib', 'src', 'app/lib/x.js', 'app/src/x.js'],
		['a file', 'app/lib/x.js', 'y.js', 'app/lib/x.js', 'app/lib/y.js'],
	])(
		'cancels a rename of %s still waiting for that tab when its dialog is closed',
		async (_, path, name, saved, to) => {
			const cancelled = vi.spyOn(toast, 'warning');
			seed({ 'app/lib/x.js': 'saved x' });
			renderEditor();
			await open(path);
			const theirs = await theirSave(saved);
			await submitRename(name);
			await waitFor(async () => expect(await waiting()).toBe(1));

			fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

			await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
			expect(cancelled).toHaveBeenCalledWith('Rename Cancelled', expect.anything());
			await theirs.land();
			await waitFor(async () => expect(await lockCount()).toBe(0));
			expect(copiesSent()).toBe(0);
			expect(sent('drop_component')).toEqual([]);
			expect(files.get(saved)).toBe('saved in the other tab');
			expect(files.has(to)).toBe(false);
		},
	);

	it.each(['answers', 'fails'])(
		'cancels a folder rename when its dialog is closed while it lists the folder, and the listing %s',
		async outcome => {
			const cancelled = vi.spyOn(toast, 'warning');
			const failed = vi.spyOn(toast, 'error');
			seed({ 'app/lib/x.js': 'saved x' });
			renderEditor();
			await open('app/lib');
			const listed = hold('get_components', 'undefined');
			if (outcome === 'fails') {
				harness.refused.add('get_components:undefined');
			}
			await submitRename('src');
			await waitFor(() => expect(harness.holds.size).toBe(0));

			fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

			// Before the listing answers: the instance and this tab's saves are free at once.
			await waitFor(async () => expect(await lockCount()).toBe(0));
			expect(isRenaming(queryClient, 'ins-1')).toBe(false);
			expect(cancelled).toHaveBeenCalledWith('Rename Cancelled', expect.anything());
			await listed();
			await act(async () => {});
			expect(failed).not.toHaveBeenCalled();
			expect(copiesSent()).toBe(0);
			expect(sent('drop_component')).toEqual([]);
			expect(files.get('app/lib/x.js')).toBe('saved x');
		},
	);

	it.each([
		['a folder', 'app/lib', 'src', 'app/src/x.js'],
		['a file', 'app/lib/x.js', 'y.js', 'app/lib/y.js'],
	])(
		'sends nothing for a rename of %s that waited for that tab through a sign-out of the instance',
		async (_, path, name, to) => {
			seed({ 'app/lib/x.js': 'saved x' });
			renderEditor();
			await open(path);
			const theirs = await theirSave('app/lib/x.js');
			await submitRename(name);
			await waitFor(async () => expect(await waiting()).toBe(1));
			const listings = sent('get_components').length;

			vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
			await theirs.land();

			await waitFor(async () => expect(await lockCount()).toBe(0));
			expect(isRenaming(queryClient, 'ins-1')).toBe(false);
			expect(sent('get_components')).toHaveLength(listings);
			expect(copiesSent()).toBe(0);
			expect(sent('drop_component')).toEqual([]);
			expect(files.has(to)).toBe(false);
		},
	);

	const otherWrites = [
		['New File', '', async () => {
			act(() => setWatchedValue('ShowAddDirectoryOrFileModalType', 'file'));
			fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'y.js' } });
			fireEvent.click(screen.getByRole('button', { name: /Add file/ }));
		}],
		['an upload', 'uploaded y', async () => {
			const input = document.getElementById('dropTarget') as HTMLInputElement;
			await act(async () => {
				fireEvent.change(input, { target: { files: [new File(['uploaded y'], 'y.js')] } });
			});
		}],
		["the assistant's setComponentFile tool", 'from the assistant', async () => {
			void setComponentFileTool({
				input: { path: 'app/lib/y.js', payload: 'from the assistant', encoding: 'utf8' },
				instanceClientParams: harness.instanceParams,
				baseURL: null,
				params: {},
			});
		}],
	] as const;

	it.each(otherWrites)(
		"holds %s in a folder until that tab's rename of the folder has dropped it, so the drop can't take it",
		async (_, written, write) => {
			seed({ 'app/lib/x.js': 'saved x' });
			renderEditor();
			await open('app/lib');
			const endRename = (await startRename(anotherTab(), 'ins-1', 'instance'))!;

			await write();
			await waitFor(async () => expect(await waiting()).toBe(1));

			expect(writesOf('app/lib/y.js')).toEqual([]);
			files.set('app/src/x.js', 'saved x');
			answer({ operation: 'drop_component', project: 'app', file: 'lib' });
			act(() => endRename());
			await waitFor(() => expect(files.get('app/lib/y.js')).toBe(written));
		},
	);

	it.each(otherWrites)("holds that tab's rename of a folder while %s is written in it", async (_, written, write) => {
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		const landed = hold('set_component_file', 'app/lib/y.js');
		await write();
		await waitFor(() => expect(harness.holds.size).toBe(0));

		let started = false;
		const starting = startRename(anotherTab(), 'ins-1', 'instance')!.then(end => {
			started = true;
			return end;
		});
		await waitFor(async () => expect(await waiting()).toBe(1));

		expect(started).toBe(false);
		await landed();
		(await starting)!();
		expect(files.get('app/lib/y.js')).toBe(written);
	});

	it.each(otherWrites)(
		'does not send %s that waited for that tab through a sign-out of the instance',
		async (_, _written, write) => {
			seed({ 'app/lib/x.js': 'saved x' });
			renderEditor();
			await open('app/lib');
			const endRename = (await startRename(anotherTab(), 'ins-1', 'instance'))!;
			await write();
			await waitFor(async () => expect(await waiting()).toBe(1));

			vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
			act(() => endRename());

			await waitFor(async () => expect(await lockCount()).toBe(0));
			await act(async () => {});
			expect(writesOf('app/lib/y.js')).toEqual([]);
		},
	);

	it("checks whether the assistant's write is to a protected .env only once that tab's rename of it is done", async () => {
		seed({ 'app/.env': 'A=1' });
		const endRename = (await startRename(anotherTab(), 'ins-1', { paths: ['app/.env'] }))!;
		const writing = setComponentFileTool({
			input: { path: 'app/.env', payload: 'A=2', encoding: 'utf8' },
			instanceClientParams: harness.instanceParams,
			baseURL: null,
			params: {},
		});
		await waitFor(async () => expect(await waiting()).toBe(1));

		expect(readsOf('app/.env')).toBe(0);
		act(() => endRename());
		await expect(writing).resolves.toMatchObject({ success: true });
		expect(readsOf('app/.env')).toBe(1);
		expect(writesOf('app/.env')).toEqual(['A=2']);
	});

	it("holds the assistant's write to app/./old.js until that tab's rename of app/old.js is done", async () => {
		seed({ 'app/old.js': 'saved old' });
		const endRename = (await startRename(anotherTab(), 'ins-1', { paths: ['app/new.js', 'app/old.js'] }))!;
		const writing = setComponentFileTool({
			input: { path: 'app/./old.js', payload: 'from the assistant', encoding: 'utf8' },
			instanceClientParams: harness.instanceParams,
			baseURL: null,
			params: {},
		});
		await waitFor(async () => expect(await waiting()).toBe(1));

		expect(sent('set_component_file')).toEqual([]);
		act(() => endRename());
		await expect(writing).resolves.toMatchObject({ success: true });
		expect(writesOf('app/old.js')).toEqual(['from the assistant']);
	});

	it('sends nothing for a New File whose dialog is closed while it waits for that tab', async () => {
		const reported = vi.spyOn(toast, 'error');
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		const endRename = (await startRename(anotherTab(), 'ins-1', 'instance'))!;
		await otherWrites[0][2]();
		await waitFor(async () => expect(await waiting()).toBe(1));

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

		await waitFor(async () => expect(await waiting()).toBe(0));
		expect(screen.queryByRole('dialog')).toBeNull();
		act(() => endRename());
		await waitFor(async () => expect(await lockCount()).toBe(0));
		await act(async () => {});
		expect(writesOf('app/lib/y.js')).toEqual([]);
		expect(view.openedEntry?.path).toBe('app/lib');
		// Settled as not sent, so the app's global failure toast never fires.
		expect(queryClient.getMutationCache().getAll().map(mutation => mutation.state.status)).toEqual(['success']);
		expect(reported).not.toHaveBeenCalled();
	});

	it.each([
		['the page is left', ({ unmount }: RenderResult) => unmount()],
		['the session loses write access', ({ rerender }: RenderResult) => {
			writeAccess.denied = true;
			rerender(editorTree());
		}],
	])('sends nothing for a New File still waiting for that tab when %s', async (_, leave) => {
		const reported = vi.spyOn(toast, 'error');
		seed({ 'app/lib/x.js': 'saved x' });
		const rendered = renderEditor();
		await open('app/lib');
		const endRename = (await startRename(anotherTab(), 'ins-1', 'instance'))!;
		await otherWrites[0][2]();
		await waitFor(async () => expect(await waiting()).toBe(1));

		leave(rendered);

		await waitFor(async () => expect(await waiting()).toBe(0));
		act(() => endRename());
		await waitFor(async () => expect(await lockCount()).toBe(0));
		await act(async () => {});
		expect(writesOf('app/lib/y.js')).toEqual([]);
		expect(queryClient.getMutationCache().getAll().map(mutation => mutation.state.status)).toEqual(['success']);
		expect(reported).not.toHaveBeenCalled();
	});

	it('sends nothing for an upload cancelled while it waits for that tab, and says so', async () => {
		const progress = vi.spyOn(toast, 'loading');
		const reported = vi.spyOn(toast, 'error');
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		const endRename = (await startRename(anotherTab(), 'ins-1', 'instance'))!;
		await otherWrites[1][2]();
		await waitFor(async () => expect(await waiting()).toBe(1));

		const cancel = progress.mock.calls.at(-1)![1]!.action as unknown as { onClick: () => void };
		act(() => cancel.onClick());

		await waitFor(async () => expect(await waiting()).toBe(0));
		await waitFor(() =>
			expect(reported).toHaveBeenCalledWith(
				'Cancelled uploads',
				expect.objectContaining({ description: 'lib/y.js cancelled' }),
			)
		);
		act(() => endRename());
		await waitFor(async () => expect(await lockCount()).toBe(0));
		expect(writesOf('app/lib/y.js')).toEqual([]);
	});

	it('reads none of the files after an upload cancelled while it waits for that tab, and lists them cancelled', async () => {
		const progress = vi.spyOn(toast, 'loading');
		const reported = vi.spyOn(toast, 'error');
		const read = vi.spyOn(FileReader.prototype, 'readAsDataURL');
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		const endRename = (await startRename(anotherTab(), 'ins-1', 'instance'))!;
		const first = new File(['uploaded y'], 'y.js');
		const second = new File(['uploaded z'], 'z.js');
		const input = document.getElementById('dropTarget') as HTMLInputElement;
		await act(async () => {
			fireEvent.change(input, { target: { files: [first, second] } });
		});
		await waitFor(async () => expect(await waiting()).toBe(1));

		const cancel = progress.mock.calls.at(-1)![1]!.action as unknown as { onClick: () => void };
		act(() => cancel.onClick());

		await waitFor(() =>
			expect(reported).toHaveBeenCalledWith(
				'Cancelled uploads',
				expect.objectContaining({ description: 'lib/y.js cancelled\nlib/z.js cancelled' }),
			)
		);
		expect(read.mock.calls.map(([file]) => file)).toEqual([first]);
		expect(progress.mock.calls.filter(([, options]) => String(options?.description).includes('z.js'))).toEqual([]);
		act(() => endRename());
		await waitFor(async () => expect(await lockCount()).toBe(0));
		expect(writesOf('app/lib/y.js')).toEqual([]);
		expect(writesOf('app/lib/z.js')).toEqual([]);
	});
});

describe('a rename whose dialog is closed while it moves files', () => {
	const sent = (operation: string) =>
		harness.post.mock.calls.filter(([, body]) => (body as OperationBody).operation === operation);

	async function submitRename(name: string) {
		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: name } });
		fireEvent.submit(input.closest('form')!);
	}

	it('stops before its next step, keeps the old folder, and counts the steps it did', async () => {
		const cancelled = vi.spyOn(toast, 'warning');
		seed({ 'app/lib/a.js': 'saved a', 'app/lib/b.js': 'saved b' });
		renderEditor();
		await open('app/lib');
		const copied = hold('set_component_file', 'app/src/a.js');
		await submitRename('src');
		await waitFor(() => expect(harness.holds.size).toBe(0));

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await copied();

		await waitFor(() =>
			expect(cancelled).toHaveBeenCalledWith(
				'Rename Cancelled',
				expect.objectContaining({ description: '2 of 6 steps completed.' }),
			)
		);
		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		expect(files.get('app/src/a.js')).toBe('saved a');
		expect(files.get('app/lib/a.js')).toBe('saved a');
		expect(files.get('app/lib/b.js')).toBe('saved b');
		expect(files.has('app/src/b.js')).toBe(false);
		expect(sent('drop_component')).toEqual([]);
	});

	it('finishes, dropping the old folder, when its last file was already being dropped', async () => {
		const renamed = vi.spyOn(toast, 'success');
		seed({ 'app/lib/a.js': 'saved a' });
		renderEditor();
		await open('app/lib');
		const dropped = hold('drop_component', 'app/lib/a.js');
		await submitRename('src');
		await waitFor(() => expect(harness.holds.size).toBe(0));

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await dropped();

		await waitFor(() => expect(renamed).toHaveBeenCalledWith('Renamed 1 File', expect.anything()));
		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		expect([...files.keys()]).toEqual(['app/src/a.js']);
		expect([...directories].filter(directory => isAtOrUnder(directory, 'app/lib'))).toEqual([]);
	});
});

describe('a rename signed out of while it moves files', () => {
	it('sends no step after the one in flight, keeps the old folder, and counts the steps it did', async () => {
		const cancelled = vi.spyOn(toast, 'warning');
		seed({ 'app/lib/a.js': 'saved a', 'app/lib/b.js': 'saved b' });
		renderEditor();
		await open('app/lib');
		const copied = hold('set_component_file', 'app/src/a.js');
		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'src' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.holds.size).toBe(0));

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		await copied();

		await waitFor(() =>
			expect(cancelled).toHaveBeenCalledWith(
				'Rename Cancelled',
				expect.objectContaining({ description: 'The session ended after 2 of 6 steps.' }),
			)
		);
		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		const operations = harness.post.mock.calls.map(([, body]) => body as OperationBody);
		expect(operations.filter(body => body.operation === 'drop_component')).toEqual([]);
		expect(operations.filter(body => body.file === 'lib/b.js' || body.file === 'src/b.js')).toEqual([]);
		expect(files.get('app/lib/a.js')).toBe('saved a');
		expect(files.get('app/lib/b.js')).toBe('saved b');
	});

	it('keeps the old folder when the session ends during its last step, and says the rename stopped', async () => {
		const cancelled = vi.spyOn(toast, 'warning');
		const renamed = vi.spyOn(toast, 'success');
		seed({ 'app/lib/a.js': 'saved a', 'app/lib/b.js': 'saved b' });
		renderEditor();
		await open('app/lib');
		const dropped = hold('drop_component', 'app/lib/b.js');
		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'src' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.holds.size).toBe(0));

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		await dropped();

		await waitFor(() =>
			expect(cancelled).toHaveBeenCalledWith(
				'Rename Cancelled',
				expect.objectContaining({ description: 'The session ended after 6 of 6 steps.' }),
			)
		);
		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		const operations = harness.post.mock.calls.map(([, body]) => body as OperationBody);
		expect(operations.filter(body => body.operation === 'drop_component').map(body => body.file)).toEqual([
			'lib/a.js',
			'lib/b.js',
		]);
		expect(renamed).not.toHaveBeenCalled();
		expect(files.get('app/src/a.js')).toBe('saved a');
		expect(files.get('app/src/b.js')).toBe('saved b');
	});

	it('leaves the selection alone when the session ends while the old folder is dropped', async () => {
		seed({ 'app/lib/a.js': 'saved a' });
		renderEditor();
		await open('app/lib');
		const dropped = hold('drop_component', 'app/lib');
		act(() => setWatchedValue('ShowRenameFileModal', true));
		await submitRename('src');
		await waitFor(() => expect(harness.holds.size).toBe(0));

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		await dropped();

		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		expect([...directories]).not.toContain('app/lib');
		expect(view.selectedItems).toEqual(['app/lib']);
		expect(view.focusedItem).toBe('app/lib');
	});

	it('reports a step that fails after the sign-out without reloading the tree it left', async () => {
		const failed = vi.spyOn(toast, 'error');
		seed({ 'app/lib/a.js': 'saved a', 'app/lib/b.js': 'saved b' });
		renderEditor();
		await open('app/lib');
		const copied = hold('set_component_file', 'app/src/a.js');
		harness.refused.add('set_component_file:app/src/a.js');
		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'src' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.holds.size).toBe(0));
		const sentBefore = harness.post.mock.calls.length;

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		await copied();

		await waitFor(() => expect(failed).toHaveBeenCalledWith('Rename Failed', expect.anything()));
		await waitFor(() => expect(isRenaming(queryClient, 'ins-1')).toBe(false));
		const sentAfter = harness.post.mock.calls.slice(sentBefore).map(([, body]) => (body as OperationBody).operation);
		expect(sentAfter).toEqual([]);
		expect(files.get('app/lib/a.js')).toBe('saved a');
	});
});

describe('a New File clicked while offline', () => {
	afterEach(() => {
		onlineManager.setOnline(true);
	});

	it('sends nothing once back online if the instance was signed out of meanwhile', async () => {
		seed({ 'app/lib/x.js': 'saved x' });
		renderEditor();
		await open('app/lib');
		const mutations = () => queryClient.getMutationCache().getAll().map(mutation => mutation.state);
		onlineManager.setOnline(false);
		act(() => setWatchedValue('ShowAddDirectoryOrFileModalType', 'file'));
		fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'y.js' } });
		fireEvent.click(screen.getByRole('button', { name: /Add file/ }));
		await waitFor(() => expect(mutations().map(mutation => mutation.isPaused)).toEqual([true]));

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		act(() => onlineManager.setOnline(true));

		await waitFor(() => expect(mutations().map(mutation => mutation.status)).toEqual(['error']));
		expect(writesOf('app/lib/y.js')).toEqual([]);
	});
});

describe('a New File asking whether to overwrite', () => {
	it('sends nothing once confirmed if its dialog closed on lost write access meanwhile', async () => {
		let answer!: (confirmed: boolean) => void;
		vi.mocked(confirmOverwrite).mockImplementationOnce(() =>
			new Promise(resolve => {
				answer = resolve;
			})
		);
		seed({ 'app/lib/x.js': 'saved x' });
		const { rerender } = renderEditor();
		await open('app/lib');
		act(() => setWatchedValue('ShowAddDirectoryOrFileModalType', 'file'));
		fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'x.js' } });
		fireEvent.click(screen.getByRole('button', { name: /Add file/ }));
		await waitFor(() => expect(answer).toBeDefined());

		writeAccess.denied = true;
		rerender(editorTree());
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await act(async () => answer(true));

		expect(writesOf('app/lib/x.js')).toEqual([]);
		expect(queryClient.getMutationCache().getAll()).toEqual([]);
	});
});

describe('a renamed file', () => {
	it('that was open but not selected stays out of the selection, so a delete takes it alone', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/a.js');
		await moveFocus('app/b.js');

		await renameOpenedEntry('c.js');
		await waitFor(() => expect(view.openedEntry?.path).toBe('app/c.js'));
		expect(view.selectedItems).toEqual(['app/a.js']);
		fireEvent.click(await askToDelete('Delete File', 'app/c.js'));

		await waitFor(() => expect([...files.keys()]).toEqual(['app/a.js']));
	});

	it('that was selected stays selected under its new name', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await open('app/b.js');

		await renameOpenedEntry('c.js');

		await waitFor(() => expect(view.openedEntry?.path).toBe('app/c.js'));
		expect(view.selectedItems).toEqual(['app/c.js']);
	});

	it('takes its unsaved edits to the new name and leaves none at the old one', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const reads = readsOf('app/a.js');

		await renameOpenedEntry('c.js');
		expect(bufferAt('app/a.js')).toBeUndefined();

		await openFile('app/c.js', 'unsaved edits to a');
		expect(readsOf('app/a.js')).toBe(reads);
		save();
		await waitFor(() => expect(files.get('app/c.js')).toBe('unsaved edits to a'));
		await open('app/b.js');
		await newFile('a.js');
		await waitFor(() => expect(view.openedEntry?.path).toBe('app/a.js'));
		await waitFor(() => expect(editor().value).toBe(''));
	});

	it('completes and keeps the edits when session storage has no room for them', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const reads = readsOf('app/a.js');
		const moved = editorFileContentKey('ins-1', 'app/c.js');
		const setItem = Storage.prototype.setItem;
		const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(
			function(this: Storage, key: string, value: string) {
				if (key === moved) {
					throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
				}
				setItem.call(this, key, value);
			},
		);
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			await renameOpenedEntry('c.js');
			await openFile('app/c.js', 'unsaved edits to a');
		} finally {
			full.mockRestore();
		}

		expect(files.has('app/a.js')).toBe(false);
		expect(sessionStorage.getItem(moved)).toBeNull();
		expect(bufferAt('app/a.js')).toBeUndefined();
		expect(cachedContents('app/a.js')).toBeUndefined();
		expect(readsOf('app/a.js')).toBe(reads);
	});

	it('keeps its unsaved edits at both names when the old one may not have been dropped', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		harness.unanswered.add('drop_component:app/a.js');

		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'c.js' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.unanswered.size).toBe(0));

		await waitFor(() => expect(bufferAt('app/c.js')).toBe('unsaved edits to a'));
		expect(bufferAt('app/a.js')).toBe('unsaved edits to a');
	});

	it('keeps its unsaved edits on the original only when the old one was not dropped', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		harness.refused.add('drop_component:app/a.js');

		act(() => setWatchedValue('ShowRenameFileModal', true));
		const input = await screen.findByLabelText('Name');
		fireEvent.change(input, { target: { value: 'c.js' } });
		fireEvent.submit(input.closest('form')!);
		await waitFor(() => expect(harness.refused.size).toBe(0));

		await waitFor(() => expect(files.has('app/c.js')).toBe(true));
		expect(bufferAt('app/a.js')).toBe('unsaved edits to a');
		expect(bufferAt('app/c.js')).toBeUndefined();
	});
});

describe('a file moved by drag and drop', () => {
	it('takes its unsaved edits along and leaves none at the old path', async () => {
		seed({ 'app/a.js': 'saved a', 'app/lib/z.js': 'saved z' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');

		await act(() => harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' }));
		await waitFor(() => expect(view.entryExists('app/a.js')).toBe(false));
		expect(bufferAt('app/a.js')).toBeUndefined();

		await openFile('app/lib/a.js', 'unsaved edits to a');
		await open('app');
		await newFile('a.js');
		await waitFor(() => expect(view.openedEntry?.path).toBe('app/a.js'));
		await waitFor(() => expect(editor().value).toBe(''));
	});

	it('onto a file that has unsaved edits replaces them', async () => {
		seed({ 'app/a.js': 'saved a', 'app/lib/a.js': 'saved lib a' });
		renderEditor();
		await openFile('app/lib/a.js', 'saved lib a');
		type('unsaved edits to lib a');
		await openFile('app/a.js', 'saved a');
		harness.shown.length = 0;

		await act(() => harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' }));
		await waitFor(() => expect(view.entryExists('app/a.js')).toBe(false));

		await openFile('app/lib/a.js', 'saved a');
		const shownAtDestination = harness.shown.filter(shown => shown.path === 'app/lib/a.js');
		expect(shownAtDestination.map(shown => shown.value)).not.toContain('saved lib a');
	});
});

describe('files moved together by drag and drop', () => {
	it('stay selected at their old paths when a Cancel stops the move before them', async () => {
		const progress = vi.spyOn(toast, 'loading');
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b', 'app/lib/z.js': 'saved z' });
		renderEditor();
		await open('app/a.js');
		act(() => view.setSelectedItems(['app/a.js', 'app/b.js']));
		const dropped = hold('drop_component', 'app/a.js');
		let move: Promise<unknown>;
		act(() => {
			move = harness.tree.onDrop!([{ index: 'app/a.js' }, { index: 'app/b.js' }], {
				targetType: 'item',
				targetItem: 'app/lib',
			});
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));

		const cancel = progress.mock.calls.at(-1)![1]!.action as unknown as { onClick: () => void };
		act(() => cancel.onClick());
		await dropped();
		await act(() => move!);

		expect(new Set(files.keys())).toEqual(new Set(['app/b.js', 'app/lib/a.js', 'app/lib/z.js']));
		expect(view.selectedItems).toEqual(['app/lib/a.js', 'app/b.js']);
	});
});

describe('files moved together when a later one fails', () => {
	it('are selected where each of them now is', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b', 'app/lib/z.js': 'saved z' });
		renderEditor();
		await open('app/a.js');
		act(() => view.setSelectedItems(['app/a.js', 'app/b.js']));
		harness.refused.add('drop_component:app/b.js');

		await act(() =>
			harness.tree.onDrop!([{ index: 'app/a.js' }, { index: 'app/b.js' }], {
				targetType: 'item',
				targetItem: 'app/lib',
			})
		);

		expect(files.has('app/a.js')).toBe(false);
		expect(files.has('app/b.js')).toBe(true);
		expect(view.selectedItems).toEqual(['app/lib/a.js', 'app/b.js']);
	});
});

describe('another instance, where the same paths exist', () => {
	it.each<[string, { opened: string; held: [operation: string, path: string]; start: () => Promise<unknown> }]>([
		['a delete', {
			opened: 'app/lib/x.js',
			held: ['drop_component', 'app/lib/x.js'],
			start: async () => fireEvent.click(await askToDelete('Delete File', 'app/lib/x.js')),
		}],
		['a file rename', {
			opened: 'app/lib/x.js',
			held: ['drop_component', 'app/lib/x.js'],
			start: () => renameOpenedEntry('y.js'),
		}],
		['a folder rename', {
			opened: 'app/lib',
			held: ['drop_component', 'app/lib'],
			start: () => renameOpenedEntry('src'),
		}],
		['New Directory', {
			opened: 'app/lib',
			held: ['set_component_file', 'app/lib/added'],
			start: () => newEntry('directory', 'added'),
		}],
	])(
		'keeps its focus and selection when %s finishes after the page moved there',
		async (_, { opened, held, start }) => {
			seed({ 'app/lib/x.js': 'saved x' });
			const { rerender } = renderEditor();
			await open(opened);
			sessionStorage.setItem('FileFocused/ins-2', JSON.stringify(opened));
			sessionStorage.setItem('FileSelected/ins-2', JSON.stringify([opened]));
			const answered = hold(...held);
			const started = start();
			await waitFor(() => expect(harness.holds.size).toBe(0));

			act(() => switchInstance(rerender, 'ins-2'));
			await answered();
			await started;
			await act(() => sleep(1));

			expect(view.focusedItem).toBe(opened);
			expect(view.selectedItems).toEqual([opened]);
		},
	);
});

describe('a file with unsaved edits moved onto the open file', () => {
	it('shows the moved edits, and Ctrl+Z cannot bring the replaced file back', async () => {
		seed({ 'app/a.js': 'saved a', 'app/lib/a.js': 'saved lib a' });
		renderEditor();
		await openFile('app/lib/a.js', 'saved lib a');
		type('unsaved edits to lib a');
		await openFile('app/a.js', 'saved a');

		await act(() => harness.tree.onDrop!([{ index: 'app/lib/a.js' }], { targetType: 'item', targetItem: 'app' }));
		await waitFor(() => expect(view.entryExists('app/lib/a.js')).toBe(false));
		await waitFor(() => expect(editor().value).toBe('unsaved edits to lib a'));
		act(() => harness.editor.undo());

		expect(editor().value).toBe('unsaved edits to lib a');
		save();
		await waitFor(() => expect(files.get('app/a.js')).toBe('unsaved edits to lib a'));
	});
});

describe('a destination edited while the move that replaced it is in flight', () => {
	it('keeps the edits typed into it', async () => {
		seed({ 'app/a.js': 'saved a', 'app/lib/a.js': 'saved lib a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const dropped = hold('drop_component', 'app/a.js');

		let move: Promise<unknown> | undefined;
		act(() => {
			move = harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' });
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));
		await openFile('app/lib/a.js', 'unsaved edits to a');
		type('typed into the destination');
		await dropped();
		await act(() => move!);

		await waitFor(() => expect(view.entryExists('app/a.js')).toBe(false));
		expect(bufferAt('app/lib/a.js')).toBe('typed into the destination');
		expect(bufferAt('app/a.js')).toBeUndefined();
	});

	it('keeps the edits typed into it when the original is not dropped', async () => {
		seed({ 'app/a.js': 'saved a', 'app/lib/a.js': 'saved lib a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const dropped = hold('drop_component', 'app/a.js');
		harness.refused.add('drop_component:app/a.js');

		let move: Promise<unknown> | undefined;
		act(() => {
			move = harness.tree.onDrop!([{ index: 'app/a.js' }], { targetType: 'item', targetItem: 'app/lib' });
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));
		await openFile('app/lib/a.js', 'unsaved edits to a');
		type('typed into the destination');
		await dropped();
		await act(() => move!);

		await waitFor(() => expect(harness.refused.size).toBe(0));
		expect(files.has('app/a.js')).toBe(true);
		expect(bufferAt('app/lib/a.js')).toBe('typed into the destination');
		expect(bufferAt('app/a.js')).toBe('unsaved edits to a');
	});
});

describe('a renamed folder', () => {
	it('stays open and selected under its new name, which is what a delete then takes', async () => {
		seed({ 'app/a.js': 'saved a', 'app/lib/x.js': 'saved x', 'app/lib/deep/y.js': 'saved y' });
		renderEditor();
		await open('app/lib');

		await renameOpenedEntry('src');
		await waitFor(() => expect(view.openedEntry?.path).toBe('app/src'));
		expect(view.selectedItems).toEqual(['app/src']);
		fireEvent.click(await askToDelete('Delete Directory', 'app/src'));

		await waitFor(() => expect([...files.keys()]).toEqual(['app/a.js']));
	});

	it('takes the folders in it that were selected too along, so a delete lists only paths that exist', async () => {
		seed({ 'app/lib/x.js': 'saved x', 'app/lib/deep/y.js': 'saved y', 'app/library/z.js': 'saved z' });
		directories.add('app/lib/empty');
		renderEditor();
		await open('app/lib');
		act(() => view.setSelectedItems(['app/lib', 'app/lib/deep', 'app/lib/empty', 'app/library']));

		await renameOpenedEntry('src');

		await waitFor(() => expect(view.openedEntry?.path).toBe('app/src'));
		expect(view.selectedItems).toEqual(['app/src', 'app/src/deep', 'app/library']);
	});

	it('keeps the folders in it selected when Rename is pressed again to remove its old name', async () => {
		seed({ 'app/lib/x.js': 'saved x', 'app/lib/deep/y.js': 'saved y' });
		renderEditor();
		await open('app/lib');
		act(() => view.setSelectedItems(['app/lib', 'app/lib/deep']));
		harness.refused.add('drop_component:app/lib');
		const copied = hold('set_component_file', 'app/src/x.js');
		act(() => setWatchedValue('ShowRenameFileModal', true));
		await submitRename('src');
		await waitFor(() => expect(harness.holds.size).toBe(0));
		const reloaded = hold('get_components', 'undefined');
		await copied();
		await waitFor(() => expect(harness.refused.size).toBe(0));
		expect(view.entryExists('app/src/deep')).toBe(false);

		await submitRename('src');
		await waitFor(() => expect([...directories]).not.toContain('app/lib'));
		await reloaded();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		expect([...directories]).toEqual(['app', 'app/src', 'app/src/deep']);
		expect(view.selectedItems).toEqual(['app/src', 'app/src/deep']);
	});

	it('takes the unsaved edits of every file in it along, and leaves nothing under its old name', async () => {
		seed({ 'app/lib/x.js': 'saved x', 'app/lib/deep/y.js': 'saved y', 'app/library.js': 'saved library' });
		sessionStorage.setItem(editorFileContentKey('ins-1', 'app/lib/gone.js'), JSON.stringify('stale edits'));
		renderEditor();
		await openFile('app/lib/x.js', 'saved x');
		type('unsaved x');
		await openFile('app/lib/deep/y.js', 'saved y');
		type('unsaved y');

		await open('app/lib');
		await renameOpenedEntry('src');
		await waitFor(() => expect(view.entryExists('app/lib')).toBe(false));

		await openFile('app/src/x.js', 'unsaved x');
		await openFile('app/src/deep/y.js', 'unsaved y');
		await openFile('app/library.js', 'saved library');
		const keys = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i));
		expect(keys.filter(key => key?.startsWith(editorFileContentKey('ins-1', 'app/lib/')))).toEqual([]);
	});
});

describe('an upload', () => {
	it('over a file with unsaved edits opens with the uploaded contents', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		await openFile('app/b.js', 'saved b');

		await upload('a.js', 'uploaded a');

		await openFile('app/a.js', 'uploaded a');
	});

	it('over the open file with unsaved edits never leaves the replaced text editable', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		type('unsaved edits to a');
		const written = hold('set_component_file', 'app/a.js');

		const input = document.getElementById('dropTarget') as HTMLInputElement;
		await act(async () => {
			fireEvent.change(input, { target: { files: [new File(['uploaded a'], 'a.js', { type: 'text/javascript' })] } });
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));
		harness.shown.length = 0;
		await written();

		await waitFor(() => expect(editor().value).toBe('uploaded a'));
		const editable = harness.shown.filter(shown => shown.path === 'app/a.js' && !shown.readOnly);
		expect(editable.map(shown => shown.incoming)).not.toContain('saved a');
	});

	it('over the open file shows the uploaded contents', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');

		await upload('a.js', 'uploaded a');

		await waitFor(() => expect(editor().value).toBe('uploaded a'));
	});

	it('sends none of its later files once the instance is signed out of and into again', async () => {
		const reported = vi.spyOn(toast, 'error');
		const uploaded = vi.spyOn(toast, 'success');
		seed({ 'app/x.js': 'saved x' });
		renderEditor();
		await openFile('app/x.js', 'saved x');
		const firstLanded = hold('set_component_file', 'app/a.js');
		const input = document.getElementById('dropTarget') as HTMLInputElement;
		await act(async () => {
			fireEvent.change(input, {
				target: { files: [new File(['uploaded a'], 'a.js'), new File(['uploaded b'], 'b.js')] },
			});
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));

		vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(-1);
		await firstLanded();

		await waitFor(() =>
			expect(reported).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ description: 'The session ended before app/b.js was written.' }),
			)
		);
		expect(writesOf('app/a.js')).toEqual(['uploaded a']);
		expect(writesOf('app/b.js')).toEqual([]);
		expect(uploaded).not.toHaveBeenCalled();
	});

	it('reports its skipped files as rejected, not cancelled, when a Cancel came too late to stop any file', async () => {
		const progress = vi.spyOn(toast, 'loading');
		const reported = vi.spyOn(toast, 'error');
		seed({ 'app/x.js': 'saved x' });
		renderEditor();
		await openFile('app/x.js', 'saved x');
		const landed = hold('set_component_file', 'app/a.js');
		const input = document.getElementById('dropTarget') as HTMLInputElement;
		await act(async () => {
			fireEvent.change(input, { target: { files: [new File(['A=1'], '.env'), new File(['uploaded a'], 'a.js')] } });
		});
		await waitFor(() => expect(harness.holds.size).toBe(0));

		const cancel = progress.mock.calls.at(-1)![1]!.action as unknown as { onClick: () => void };
		act(() => cancel.onClick());
		await landed();

		await waitFor(() =>
			expect(reported).toHaveBeenCalledWith(
				'Rejected uploads',
				expect.objectContaining({ description: 'Sensitive files and folders starting with . are skipped.' }),
			)
		);
		expect(reported).not.toHaveBeenCalledWith('Cancelled uploads', expect.anything());
		expect(writesOf('app/a.js')).toEqual(['uploaded a']);
	});

	it('takes no lock for a file whose read a Cancel overtook, and lists it cancelled', async () => {
		const progress = vi.spyOn(toast, 'loading');
		const reported = vi.spyOn(toast, 'error');
		const read = FileReader.prototype.readAsDataURL;
		let finishRead!: () => void;
		vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function(this: FileReader, blob: Blob) {
			finishRead = () => read.call(this, blob);
		});
		seed({ 'app/x.js': 'saved x' });
		renderEditor();
		await openFile('app/x.js', 'saved x');
		const input = document.getElementById('dropTarget') as HTMLInputElement;
		await act(async () => {
			fireEvent.change(input, { target: { files: [new File(['uploaded a'], 'a.js')] } });
		});
		await waitFor(() => expect(finishRead).toBeDefined());
		const requested = vi.spyOn(locks, 'request');

		const cancel = progress.mock.calls.at(-1)![1]!.action as unknown as { onClick: () => void };
		act(() => cancel.onClick());
		await act(async () => finishRead());

		await waitFor(() =>
			expect(reported).toHaveBeenCalledWith(
				'Cancelled uploads',
				expect.objectContaining({ description: 'a.js cancelled' }),
			)
		);
		expect(requested).not.toHaveBeenCalled();
		expect(writesOf('app/a.js')).toEqual([]);
	});
});

describe('a file replaced while open with the text it already shows', () => {
	async function typeAndSave(text: string) {
		type(text);
		save();
		await waitFor(() => expect(files.get('app/a.js')).toBe(text));
		await waitFor(() => expect(bufferAt('app/a.js')).toBeUndefined());
	}

	async function replacedAndLoaded(replace: () => Promise<void>, text: string) {
		const reads = readsOf('app/a.js');
		await replace();
		await waitFor(() => expect(readsOf('app/a.js')).toBeGreaterThan(reads));
		await loaded(text);
	}

	async function loaded(text: string) {
		await waitFor(() => expect(view.openedEntryContents).toBe(text));
		await waitFor(() => expect(editor().readOnly).toBe(false));
		await act(async () => {});
	}

	it.each([
		['an upload', 'uploaded a', () => upload('a.js', 'uploaded a')],
		['New File', '', () => newFile('a.js')],
		[
			'a move onto it',
			'moved a',
			async () => {
				await act(() => harness.tree.onDrop!([{ index: 'app/lib/a.js' }], { targetType: 'item', targetItem: 'app' }));
				await waitFor(() => expect(view.entryExists('app/lib/a.js')).toBe(false));
			},
		],
	])('cannot be undone back to the replaced file after %s', async (_, text, replace) => {
		seed({ 'app/a.js': 'saved a', 'app/lib/a.js': text });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		await typeAndSave(text);

		await replacedAndLoaded(replace, text);
		const writes = writesOf('app/a.js').length;
		act(() => harness.editor.undo());
		save();

		expect(editor().value).toBe(text);
		expect(bufferAt('app/a.js')).toBeUndefined();
		expect(writesOf('app/a.js')).toHaveLength(writes);
		expect(files.get('app/a.js')).toBe(text);
	});

	it('cannot be undone back when the new contents load before the editor ever sees them missing', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		await typeAndSave('uploaded a');
		harness.shown.length = 0;

		await replacedAndLoaded(() => upload('a.js', 'uploaded a'), 'uploaded a');
		act(() => harness.editor.undo());

		expect(harness.shown.filter(shown => shown.path === 'app/a.js').map(shown => shown.incoming)).not.toContain(
			undefined,
		);
		expect(editor().value).toBe('uploaded a');
	});

	it('cannot be undone back when the editor sees the contents missing while they reload', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		await typeAndSave('uploaded a');
		const reloaded = hold('get_component_file', 'app/a.js');
		harness.shown.length = 0;

		await upload('a.js', 'uploaded a');
		await waitFor(() => expect(view.openedEntryContents).toBeUndefined());
		await reloaded();
		await loaded('uploaded a');
		act(() => harness.editor.undo());

		expect(harness.shown.filter(shown => shown.path === 'app/a.js').map(shown => shown.incoming)).toContain(undefined);
		expect(editor().value).toBe('uploaded a');
	});

	it('cannot be undone back when the editor went to another file and returned before the reload', async () => {
		seed({ 'app/a.js': 'saved a', 'app/b.js': 'saved b' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		await typeAndSave('uploaded a');
		const reloaded = hold('get_component_file', 'app/a.js');

		await upload('a.js', 'uploaded a');
		// Back before the model left on the switch is disposed, which waits a tick after it detaches.
		act(() => view.setFocusedItem('app/b.js'));
		act(() => view.setFocusedItem('app/a.js'));
		expect(harness.models.get('app/a.js')?.disposed).toBe(false);
		await reloaded();
		await loaded('uploaded a');
		act(() => harness.editor.undo());

		expect(editor().value).toBe('uploaded a');
	});

	it("cannot be undone into another instance's file at the same path", async () => {
		seed({ 'app/a.js': 'saved a' });
		const { rerender } = renderEditor();
		await openFile('app/a.js', 'saved a');
		await typeAndSave('saved a, edited');
		// Last open there too, or the tree would open its first row.
		sessionStorage.setItem('FileFocused/ins-2', JSON.stringify('app/a.js'));

		act(() => switchInstance(rerender, 'ins-2'));
		await loaded('saved a, edited');
		act(() => harness.editor.undo());
		save();

		expect(editor().value).toBe('saved a, edited');
		expect(bufferAt('app/a.js', 'ins-2')).toBeUndefined();
	});

	it('still undoes typing and saving that came before nothing was replaced', async () => {
		seed({ 'app/a.js': 'saved a' });
		renderEditor();
		await openFile('app/a.js', 'saved a');
		await typeAndSave('saved a, edited');

		act(() => harness.editor.undo());

		expect(editor().value).toBe('saved a');
	});
});
