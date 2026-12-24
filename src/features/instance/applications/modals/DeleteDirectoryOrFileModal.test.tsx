/**
 * @vitest-environment jsdom
 */
/**
 * The delete modal is the mutation point every delete path funnels through — including the global
 * Cmd+Delete shortcut, which sets no capability flag. These assert the modal itself refuses a
 * selection containing a protected component (running the real `isProtectedPath`), so the guard
 * survives a capability check being bypassed upstream.
 *
 * They also assert that the dialog names exactly what confirming it deletes, wherever the focus and the
 * selection are.
 */
import { buildItems } from '@/features/instance/applications/components/ApplicationsSidebar/buildItems';
import {
	calculateRootEntries,
} from '@/features/instance/applications/components/ApplicationsSidebar/calculateRootEntries';
import type { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import type { FileEntry } from '@/features/instance/applications/context/fileEntry';
import type { DeleteSelectedItemsCallbacks } from '@/features/instance/applications/lib/deleteSelectedItems';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import type { ReactElement } from 'react';
import type { TreeItemIndex } from 'react-complex-tree';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { rootEntries } = calculateRootEntries([
	{ name: 'status-check', package: '@harperdb/akamai-status@1.0.0', entries: [{ name: 'resources.js' }] },
	{ name: 'chisels', package: 'https://github.com/acme/chisels', entries: [{ name: 'index.js' }] },
	{ name: 'tongs', package: 'https://github.com/acme/tongs', entries: [] },
	{
		name: 'anvils',
		entries: [{ name: 'horn.js' }, { name: 'index.js' }, { name: 'lib', entries: [{ name: 'heat.js' }] }],
	},
	{ name: 'forge', entries: [] },
]);

let openedEntry: DirectoryEntry | FileEntry | undefined;
let focusedItem: TreeItemIndex | undefined;
let selectedItems: TreeItemIndex[] = [];

/** Focuses a row, which opens it, as a click does. Arrow keys and right-clicks leave others `selected`. */
function focus(path: string, selected: string[] = [path]) {
	openedEntry = buildItems(rootEntries).items[path]?.data;
	focusedItem = path;
	selectedItems = selected;
}

let currentBranches: { settings: Record<string, string[] | true>; known: boolean } = { settings: {}, known: false };

vi.mock('@/features/instance/applications/hooks/useBranchedDatabases', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/instance/applications/hooks/useBranchedDatabases')>()),
	useApplicationsBranchedDatabases: (projects: readonly string[]) => ({
		settings: projects.flatMap((project) => {
			const setting = currentBranches.settings[project];
			return setting ? [{ project, setting }] : [];
		}),
		known: currentBranches.known,
	}),
}));

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ entityId: 'test-instance', entityType: 'instance', instanceClient: { post } }),
}));

vi.mock('@/features/instance/applications/hooks/useEditorView', () => ({
	useEditorView: () => ({
		openedEntry,
		focusedItem,
		rootEntries,
		selectedItems,
		reloadRootEntries: vi.fn(),
		setFocusedItem: vi.fn(),
		setSelectedItems: vi.fn(),
	}),
}));

vi.mock('@/lib/events/watcher', () => ({
	useWatchedValue: () => ({ value: true, trigger: undefined }),
	setWatchedValue: vi.fn(),
}));

const operations = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: (operation: string) => !operations.denied.has(operation),
}));
vi.mock('@/lib/attemptToRestoreFocus', () => ({ attemptToRestoreFocus: vi.fn() }));
vi.mock('@/integrations/api/instance/applications/dropComponent', () => ({ dropComponent: vi.fn() }));
vi.mock('@/react-query/queryClient', () => ({ errorHandler: vi.fn() }));

const { toast, deleteSelectedItems } = vi.hoisted(() => ({
	toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
	deleteSelectedItems: vi.fn(async (_items: readonly string[], _callbacks: DeleteSelectedItemsCallbacks) => ({
		lastSplit: [] as string[],
	})),
}));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/features/instance/applications/lib/deleteSelectedItems', () => ({ deleteSelectedItems }));

import { dropComponent } from '@/integrations/api/instance/applications/dropComponent';
import { setWatchedValue } from '@/lib/events/watcher';
import { DeleteDirectoryOrFileModal } from './DeleteDirectoryOrFileModal';

// A seeded answer is fresh unless `stale`, which makes the modal ask again, and the instance refuses (`post`).
function renderWithQueryClient(ui: ReactElement, harperVersion?: string, { stale = false } = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	if (harperVersion) {
		client.setQueryData(['registration_info', 'test-instance'], { version: harperVersion }, {
			updatedAt: stale ? 0 : Date.now(),
		});
	}
	return render(ui, {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
}

// Radix dialogs rely on a couple of DOM APIs jsdom doesn't implement.
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.scrollIntoView ??= () => undefined;
	if (typeof window.PointerEvent === 'undefined') {
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	}
});

beforeEach(() => {
	post.mockRejectedValue(
		new AxiosError('Forbidden', 'ERR_BAD_REQUEST', undefined, undefined, { status: 403 } as AxiosResponse),
	);
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	currentBranches = { settings: {}, known: false };
});

// Cancel, the destructive action, and Radix's own "X" close button all render; target the action
// by its accessible name so neither Cancel nor the close button is clicked by position.
function confirmDelete(name: string) {
	fireEvent.click(screen.getByRole('button', { name }));
}

function expectDialog(name: string, paths: string[]) {
	const dialog = screen.getByRole('dialog', { name });
	expect(within(dialog).getByText((_, node) => node?.textContent === paths.join('\n'))).toBeTruthy();
}

async function expectDeleted(paths: string[]) {
	await waitFor(() => expect(deleteSelectedItems).toHaveBeenCalledTimes(1));
	expect([...deleteSelectedItems.mock.calls[0][0]].reverse()).toEqual(paths);
	expect(toast.error).not.toHaveBeenCalled();
}

describe('DeleteDirectoryOrFileModal', () => {
	it('stays closed for a session that cannot drop components', () => {
		focus('anvils');
		operations.denied.add('drop_component');
		try {
			vi.mocked(setWatchedValue).mockClear();
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);
			expect(screen.queryByRole('dialog')).toBeNull();
			expect(setWatchedValue).toHaveBeenCalledWith('ShowDeleteDirectoryOrFileModal', false);
		} finally {
			operations.denied.clear();
		}
	});

	it.each(['newApplication', 'importedApplications'])(
		'stays closed for the %s row, which is nothing to delete',
		row => {
			focus(row);
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			expect(screen.queryByRole('dialog')).toBeNull();
			expect(setWatchedValue).toHaveBeenCalledWith('ShowDeleteDirectoryOrFileModal', false);
		},
	);

	it.each([
		['a protected component', 'status-check', ['status-check'], 'Remove Imported Application'],
		['a selection containing one', 'status-check', ['anvils', 'status-check'], 'Delete Items'],
		['a selection containing a row of the tree itself', 'newApplication', ['anvils', 'newApplication'], 'Delete Items'],
	])('refuses to delete %s', async (_, refused, paths, name) => {
		focus(paths[0], paths);
		renderWithQueryClient(<DeleteDirectoryOrFileModal />);

		confirmDelete(name);

		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith(
				expect.stringMatching(/ refused$/),
				{ description: expect.stringContaining(`${refused} is managed by Harper`) },
			)
		);
		expect(deleteSelectedItems).not.toHaveBeenCalled();
	});

	it('refuses to delete the file of a protected component that the focus moved to', async () => {
		focus('status-check/resources.js', ['anvils/index.js']);
		renderWithQueryClient(<DeleteDirectoryOrFileModal />);

		confirmDelete('Delete File');

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Delete refused', expect.anything()));
		expect(deleteSelectedItems).not.toHaveBeenCalled();
	});

	it.each([
		['a file', ['anvils/index.js'], 'Delete File', 'delete this file'],
		['a folder', ['anvils/lib'], 'Delete Directory', 'delete this directory'],
		['an application', ['anvils'], 'Delete Application', 'delete this application'],
		['an imported application', ['chisels'], 'Remove Imported Application', 'remove this imported application'],
		['a file inside an imported application', ['chisels/index.js'], 'Delete File', 'delete this file'],
		['a file the tree has not listed yet', ['anvils/new.js'], 'Delete Item', 'delete this item'],
		['a selection of several', ['anvils/index.js', 'anvils/lib', 'forge'], 'Delete Items', 'delete these 3 items'],
		['several imported applications', ['chisels', 'tongs'], 'Remove Items', 'remove these 2 items'],
		['an imported application and a file', ['chisels', 'anvils/index.js'], 'Delete Items', 'delete these 2 items'],
	])('describes %s, and deletes just that', async (_, paths, name, question) => {
		focus(paths[0], paths);
		renderWithQueryClient(<DeleteDirectoryOrFileModal />);

		expectDialog(name, paths);
		expect(screen.getByText(`Are you sure you want to ${question}?`)).toBeTruthy();

		confirmDelete(name);
		await expectDeleted(paths);
	});

	it.each([
		['another file', ['anvils/index.js']],
		['its application', ['anvils']],
		['several others', ['anvils/index.js', 'anvils/lib']],
		['a protected component', ['status-check']],
	])('deletes the file the focus moved to while %s stays selected', async (_, selected) => {
		focus('anvils/horn.js', selected);
		renderWithQueryClient(<DeleteDirectoryOrFileModal />);

		expectDialog('Delete File', ['anvils/horn.js']);

		confirmDelete('Delete File');
		await expectDeleted(['anvils/horn.js']);
	});

	it('deletes the selection when no row has the focus', async () => {
		focus('anvils/horn.js');
		openedEntry = undefined;
		focusedItem = undefined;
		renderWithQueryClient(<DeleteDirectoryOrFileModal />);

		expectDialog('Delete File', ['anvils/horn.js']);

		confirmDelete('Delete File');
		await expectDeleted(['anvils/horn.js']);
	});

	it('keeps its target when something that finishes behind it moves the focus and the selection', async () => {
		focus('anvils/horn.js');
		const { rerender } = renderWithQueryClient(<DeleteDirectoryOrFileModal />);

		focus('anvils');
		rerender(<DeleteDirectoryOrFileModal />);
		expectDialog('Delete File', ['anvils/horn.js']);

		confirmDelete('Delete File');
		await expectDeleted(['anvils/horn.js']);
	});

	describe('an application on a private database copy', () => {
		const KEPT = 'Successfully dropped: anvils. Any branched database storage this application owns was left in place; '
			+ 'drop it again with restart: true to discard that data';

		it('says the copy may stay on disk while the version is unread', () => {
			focus('anvils');
			currentBranches = { settings: { anvils: ['data'] }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			expect(screen.getByText(/runs on a private copy of data/).textContent).toContain(
				'Harper may leave that copy on disk, depending on its version.',
			);
		});

		it('stops promising either fate once a refresh of the version is refused', async () => {
			focus('anvils');
			currentBranches = { settings: { anvils: ['data'] }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />, '5.4.0', { stale: true });

			const note = () => screen.getByText(/runs on a private copy of data/).textContent;
			expect(note()).toContain('Harper discards that copy by itself');
			await waitFor(() => expect(note()).toContain('Harper may leave that copy on disk, depending on its version.'));
			expect(post).toHaveBeenCalledWith('/', { operation: 'registration_info' });
		});

		it('says Harper discards the copy by itself from 5.4.0-alpha.2', () => {
			focus('anvils');
			currentBranches = { settings: { anvils: ['data'] }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />, '5.4.0-beta.2');

			const note = screen.getByText(/runs on a private copy of data/).textContent;
			expect(note).toContain('Harper discards that copy by itself once no worker has the application loaded');
			expect(note).not.toContain('keeps');
		});

		it('says Harper keeps the copy before 5.4.0-alpha.2', () => {
			focus('anvils');
			currentBranches = { settings: { anvils: ['data'] }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />, '5.4.0-alpha.1');

			const note = screen.getByText(/runs on a private copy of data/).textContent;
			expect(note).toContain('Harper keeps that copy on disk when it removes an application without a restart');
			expect(note).not.toContain('discards that copy by itself');
		});

		it('promises neither while the version is unread', () => {
			focus('anvils', ['anvils', 'forge']);
			currentBranches = { settings: { anvils: ['data'], forge: true }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			const note = screen.getByText(/runs on a private copy of data/).textContent;
			expect(note).toContain('Harper may leave those copies on disk, depending on its version.');
		});

		it('names every application whose copies Harper will discard', () => {
			focus('anvils', ['anvils', 'forge']);
			currentBranches = { settings: { anvils: ['data'], forge: true }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />, '5.4.0');

			expect(screen.getByText(/runs on a private copy of data/).textContent).toContain(
				'Harper discards those copies by itself once no worker has those applications loaded',
			);
		});

		it('names the copy of every application in the selection', () => {
			focus('anvils', ['anvils', 'forge', 'anvils/index.js']);
			currentBranches = { settings: { anvils: ['data'], forge: true }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			expect(
				screen.getByText(
					/anvils runs on a private copy of data\. forge runs on a private copy of all databases except system\./,
				),
			).toBeTruthy();
		});

		it.each([
			['it alone is selected', ['anvils/index.js']],
			['the application is still selected', ['anvils']],
		])('says nothing about the copy when deleting a file inside the application while %s', (_, selected) => {
			focus('anvils/index.js', selected);
			currentBranches = { settings: { anvils: ['data'] }, known: true };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			expect(screen.queryByText(/runs on a private copy/)).toBeNull();
		});

		it('says nothing about the copy until the setting is current', () => {
			focus('anvils');
			currentBranches = { settings: { anvils: ['data'] }, known: false };
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			expect(screen.queryByText(/runs on a private copy/)).toBeNull();
		});

		it("shows Harper's answer when it kept the copy, and forgets the dropped application's setting", async () => {
			const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
			focus('anvils');
			vi.mocked(dropComponent).mockResolvedValue({ message: KEPT });
			deleteSelectedItems.mockImplementationOnce(async (_items, callbacks) => {
				await callbacks.dropItem('anvils', undefined);
				return { lastSplit: [] };
			});
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			confirmDelete('Delete Application');

			await waitFor(() =>
				expect(toast.warning).toHaveBeenCalledWith(
					'Delete completed, private database copy left on disk',
					expect.objectContaining({ description: KEPT }),
				)
			);
			expect(toast.success).not.toHaveBeenCalled();
			expect(invalidate).toHaveBeenCalledWith({ queryKey: ['get_configuration', 'test-instance'] });
			invalidate.mockRestore();
		});

		it("forgets the application's setting even when Harper's answer to the drop was lost", async () => {
			const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
			focus('anvils');
			vi.mocked(dropComponent).mockRejectedValue(new Error('timeout of 60000ms exceeded'));
			deleteSelectedItems.mockImplementationOnce(async (_items, callbacks) => {
				await callbacks.dropItem('anvils', undefined).catch(() => undefined);
				return { lastSplit: [] };
			});
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			confirmDelete('Delete Application');

			await waitFor(() =>
				expect(invalidate).toHaveBeenCalledWith({ queryKey: ['get_configuration', 'test-instance'] })
			);
			invalidate.mockRestore();
		});

		it("doesn't read a file's drop as the application's", async () => {
			focus('anvils/index.js');
			vi.mocked(dropComponent).mockResolvedValue({ message: KEPT });
			deleteSelectedItems.mockImplementationOnce(async (_items, callbacks) => {
				await callbacks.dropItem('anvils', 'index.js');
				return { lastSplit: [] };
			});
			renderWithQueryClient(<DeleteDirectoryOrFileModal />);

			confirmDelete('Delete File');

			await waitFor(() => expect(toast.success).toHaveBeenCalled());
			expect(toast.warning).not.toHaveBeenCalled();
		});
	});
});
