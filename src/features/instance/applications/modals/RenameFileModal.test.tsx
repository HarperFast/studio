/**
 * @vitest-environment jsdom
 */
import type { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import type { FileEntry } from '@/features/instance/applications/context/fileEntry';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const indexJs: FileEntry = { name: 'index.js', path: 'my-app/index.js', project: 'my-app' } as FileEntry;
const state = vi.hoisted(() => ({
	openedEntry: undefined as unknown,
	renameFiles: vi.fn(),
	getComponents: vi.fn(),
}));

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ entityId: 'test-instance', entityType: 'instance' }),
}));
vi.mock('@/features/instance/applications/hooks/useEditorView', () => ({
	useEditorView: () => ({ openedEntry: state.openedEntry, entryExists: () => false, reloadRootEntries: vi.fn() }),
}));
vi.mock('@/features/instance/applications/hooks/useRenameFiles', () => ({ useRenameFiles: () => state.renameFiles }));
vi.mock('@/lib/events/watcher', () => ({
	useWatchedValue: () => ({ value: true, trigger: undefined }),
	setWatchedValue: vi.fn(),
}));
const operations = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: (operation: string) => !operations.denied.has(operation),
}));
vi.mock('@/features/instance/applications/hooks/useBranchedDatabases', () => ({
	usePayloadBranchedDatabasesAvailable: () => false,
}));
vi.mock('@/lib/attemptToRestoreFocus', () => ({ attemptToRestoreFocus: vi.fn() }));
vi.mock('@/integrations/api/instance/applications/dropComponent', () => ({ dropComponent: vi.fn() }));
vi.mock('@/integrations/api/instance/applications/setComponentFile', () => ({ setComponentFile: vi.fn() }));
vi.mock('@/integrations/api/instance/applications/getComponents', () => ({ getComponents: state.getComponents }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { dropComponent } from '@/integrations/api/instance/applications/dropComponent';
import { rejectReplicationFailures } from '@/integrations/api/replication';
import { setWatchedValue } from '@/lib/events/watcher';
import { toast } from 'sonner';
import { RenameFileModal } from './RenameFileModal';

function renderWithQueryClient(ui: ReactElement) {
	return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

beforeAll(() => {
	// Radix Dialog relies on DOM APIs jsdom doesn't implement.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	state.openedEntry = indexJs;
	vi.clearAllMocks();
});

afterEach(cleanup);

async function typeName(value: string) {
	await act(async () => {
		fireEvent.change(screen.getByLabelText('Name'), { target: { value } });
	});
}

async function leaveName() {
	await act(async () => {
		fireEvent.blur(screen.getByLabelText('Name'));
	});
}

function renameButton() {
	return screen.getByRole('button', { name: /Rename/ }) as HTMLButtonElement;
}

describe('RenameFileModal', () => {
	it.each(['get_component_file', 'set_component_file', 'drop_component'])(
		'stays closed for a session that cannot run %s, whichever shortcut asked',
		(operation) => {
			operations.denied.add(operation);
			try {
				vi.mocked(setWatchedValue).mockClear();
				renderWithQueryClient(<RenameFileModal />);
				expect(screen.queryByRole('dialog')).toBeNull();
				expect(setWatchedValue).toHaveBeenCalledWith('ShowRenameFileModal', false);
			} finally {
				operations.denied.clear();
			}
		},
	);

	it('stops the name at the 50 characters the form accepts, and says so there', () => {
		renderWithQueryClient(<RenameFileModal />);
		const name = screen.getByLabelText('Name') as HTMLInputElement;
		expect(name.maxLength).toBe(50);

		fireEvent.change(name, { target: { value: 'a'.repeat(50) } });
		expect(screen.getByText('Maximum 50 characters reached.')).toBeTruthy();
	});

	it('shows the reason when Enter is pressed, then clears it once the name is fixed', async () => {
		renderWithQueryClient(<RenameFileModal />);
		await typeName('index(1).js');
		await act(async () => {
			fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
		});

		const message = 'Names can only contain letters, numbers, underscores, hyphens, periods, and spaces.';
		expect(await screen.findByText(message)).toBeTruthy();
		expect(renameButton().disabled).toBe(true);

		await typeName('renamed.js');
		await waitFor(() => expect(screen.queryByText(message)).toBeNull());
		expect(renameButton().disabled).toBe(false);
	});

	it('enables Rename after a single change, such as pasting a new name', async () => {
		renderWithQueryClient(<RenameFileModal />);
		await typeName('renamed.js');

		await waitFor(() => expect(renameButton().disabled).toBe(false));
	});

	it.each([
		[
			"a character names can't hold",
			'index(1).js',
			'Names can only contain letters, numbers, underscores, hyphens, periods, and spaces.',
		],
		['the current name', 'index.js', 'Please enter a new name.'],
		['only spaces', '   ', 'Please enter a valid name.'],
	])('explains why %s is refused once the field is left', async (_, value, message) => {
		renderWithQueryClient(<RenameFileModal />);
		await typeName('renamed.js');
		await typeName(value);
		expect(screen.queryByText(message)).toBeNull();

		await leaveName();

		expect(await screen.findByText(message)).toBeTruthy();
		expect(renameButton().disabled).toBe(true);
	});

	it('names the peer it failed to reach when the original folder is left behind', async () => {
		state.openedEntry = {
			name: 'lib',
			path: 'my-app/lib',
			project: 'my-app',
			entries: [{ name: 'a.js', path: 'my-app/lib/a.js', project: 'my-app' }],
		};
		state.getComponents.mockResolvedValue({
			name: 'components',
			entries: [{ name: 'my-app', entries: [{ name: 'lib', entries: [{ name: 'a.js' }] }] }],
		});
		state.renameFiles.mockResolvedValue(true);
		vi.mocked(dropComponent).mockImplementation(() =>
			Promise.resolve(rejectReplicationFailures({
				data: {
					message: 'Successfully deleted: lib',
					replicated: [{ node: 'node-2', reason: 'timed out', status: 'failed' }],
				},
			})) as never
		);
		renderWithQueryClient(<RenameFileModal />);

		await typeName('src');
		await waitFor(() => expect(renameButton().disabled).toBe(false));
		await act(async () => {
			fireEvent.click(renameButton());
		});

		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('Rename Failed', {
				description: 'Failed to replicate to the peer node:\nnode-2: timed out',
			})
		);
		expect(dropComponent).toHaveBeenCalledWith(expect.objectContaining({ project: 'my-app', file: 'lib' }));
	});

	describe('a protected .env file', () => {
		const env: FileEntry = { name: '.env', path: 'my-app/.env', project: 'my-app', protected: true };
		const config: DirectoryEntry = {
			name: 'config',
			path: 'my-app/config',
			project: 'my-app',
			entries: [
				{ name: 'app.yaml', path: 'my-app/config/app.yaml', project: 'my-app' },
				{ name: '.env', path: 'my-app/config/.env', project: 'my-app', protected: true },
			],
		};

		it.each([
			['the file', env, '.env is a protected .env file.'],
			['a folder that holds one', config, 'config holds a protected .env file, config/.env.'],
		])('offers no Rename for %s, and says why', async (_, entry, reason) => {
			state.openedEntry = entry;
			renderWithQueryClient(<RenameFileModal />);

			expect(screen.getByText(reason, { exact: false }).textContent).toMatch(/would lose them\.$/);
			expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true);
			await act(async () => {
				fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
			});
			expect(renameButton().disabled).toBe(true);
			expect(state.renameFiles).not.toHaveBeenCalled();
		});

		it('puts focus on Cancel, since the name it would focus is disabled', async () => {
			state.openedEntry = env;
			renderWithQueryClient(<RenameFileModal />);

			await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
		});

		it('still focuses the name for a file it can rename', async () => {
			renderWithQueryClient(<RenameFileModal />);

			await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name')));
		});

		it('sends nothing when the file turns out protected after a new name was typed', async () => {
			state.openedEntry = { ...env, protected: undefined };
			const client = new QueryClient();
			const ui = () => (
				<QueryClientProvider client={client}>
					<RenameFileModal />
				</QueryClientProvider>
			);
			const { rerender } = render(ui());
			await typeName('.env.old');
			await waitFor(() => expect(renameButton().disabled).toBe(false));

			state.openedEntry = env;
			rerender(ui());
			expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true);
			await act(async () => {
				fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
			});

			expect(state.renameFiles).not.toHaveBeenCalled();
		});

		it('renames an .env file Harper did not flag, as before 5.2', async () => {
			state.openedEntry = { ...env, protected: undefined };
			renderWithQueryClient(<RenameFileModal />);
			expect(screen.queryByText(/protected/)).toBeNull();

			await typeName('.env.old');
			await waitFor(() => expect(renameButton().disabled).toBe(false));
			await act(async () => {
				fireEvent.click(renameButton());
			});

			await waitFor(() =>
				expect(state.renameFiles).toHaveBeenCalledWith(
					[{ from: 'my-app/.env', to: 'my-app/.env.old' }],
					expect.anything(),
				)
			);
		});

		it('refuses a folder whose fresh listing holds one the tree had not flagged, before moving anything', async () => {
			state.openedEntry = { ...config, entries: [config.entries[0], { ...config.entries[1], protected: undefined }] };
			state.getComponents.mockResolvedValue({
				name: 'components',
				entries: [{
					name: 'my-app',
					entries: [{ name: 'config', entries: [{ name: 'app.yaml' }, { name: '.env', protected: true }] }],
				}],
			});
			renderWithQueryClient(<RenameFileModal />);

			await typeName('settings');
			await waitFor(() => expect(renameButton().disabled).toBe(false));
			await act(async () => {
				fireEvent.click(renameButton());
			});

			await waitFor(() =>
				expect(toast.error).toHaveBeenCalledWith(
					'Rename Failed',
					{ description: expect.stringContaining('config holds a protected .env file, config/.env.') },
				)
			);
			expect(state.renameFiles).not.toHaveBeenCalled();
		});
	});
});
